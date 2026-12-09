using System;
using System.Collections.Generic;
using System.Diagnostics;
using System.Drawing;
using System.Drawing.Drawing2D;
using System.IO;
using System.Runtime.InteropServices;
using System.Text;
using System.Threading;
using System.Web.Script.Serialization;
using System.Windows.Forms;

namespace AnyMathOcrTrayApp
{
    internal static class NativeMethods
    {
        [DllImport("user32.dll", CharSet = CharSet.Auto)]
        public static extern bool DestroyIcon(IntPtr handle);

        [DllImport("user32.dll", CharSet = CharSet.Auto)]
        public static extern IntPtr FindWindow(string lpClassName, string lpWindowName);
    }

    internal sealed class TrayContext : ApplicationContext
    {
        private const string ShowEventName = @"Local\AnyMathOcrTrayShowEvent";

        private readonly string _scriptDir;
        private readonly string _repoRoot;
        private readonly string _envFile;
        private readonly string _workerScript;
        private readonly string _logFile;
        private readonly string _statusFile;
        private readonly string _iconFile;
        private readonly string _pythonExe;

        private readonly NotifyIcon _notifyIcon;
        private readonly ToolStripMenuItem _statusItem;
        private readonly ToolStripMenuItem _toggleItem;
        private readonly ToolStripMenuItem _startupItem;
        private readonly Dictionary<string, Icon> _icons;
        private readonly System.Windows.Forms.Timer _timer;
        private readonly EventWaitHandle _showEvent;
        private readonly Thread _signalThread;
        private readonly JavaScriptSerializer _json = new JavaScriptSerializer();

        private volatile bool _exiting;
        private Process _workerProc;
        private int _lastJobsDone;
        private string _currentState = "stopped";
        private string _targetUrl = "http://localhost:8095";

        public TrayContext(string explicitWorkerDir, string explicitEnvFile, bool startPaused)
        {
            string exeDir = AppDomain.CurrentDomain.BaseDirectory.TrimEnd('\\', '/');
            string cfgEnvFile;
            _scriptDir = ResolveWorkerDir(explicitWorkerDir, exeDir, out cfgEnvFile);
            _repoRoot = Path.GetFullPath(Path.Combine(_scriptDir, "..", ".."));
            if (!string.IsNullOrEmpty(explicitEnvFile)) _envFile = explicitEnvFile;
            else if (!string.IsNullOrEmpty(cfgEnvFile)) _envFile = cfgEnvFile;
            else _envFile = Path.Combine(_repoRoot, ".env.ocr-worker");
            _workerScript = Path.Combine(_scriptDir, "worker.py");
            _logFile = Path.Combine(_scriptDir, "worker.log");
            _statusFile = Path.Combine(_scriptDir, "status.json");
            string localIcon = Path.Combine(exeDir, "anymath-ocr.ico");
            _iconFile = File.Exists(localIcon) ? localIcon : Path.Combine(_scriptDir, "anymath-ocr.ico");
            _pythonExe = ResolvePythonExe(_repoRoot);

            _icons = new Dictionary<string, Icon>
            {
                { "stopped",  CreateStateIcon(Color.FromArgb(100, 116, 139), Color.Transparent, false) },
                { "idle",     CreateStateIcon(Color.FromArgb(31, 79, 216), Color.FromArgb(34, 197, 94), true) },
                { "working",  CreateStateIcon(Color.FromArgb(22, 128, 61), Color.FromArgb(250, 204, 21), true) },
                { "gpu_busy", CreateStateIcon(Color.FromArgb(31, 79, 216), Color.FromArgb(245, 158, 11), true) },
                { "error",    CreateStateIcon(Color.FromArgb(179, 38, 30), Color.FromArgb(254, 202, 202), true) },
            };

            _statusItem = new ToolStripMenuItem("AnyMath OCR — Выключен") { Enabled = false };
            _toggleItem = new ToolStripMenuItem("Включить OCR");
            _toggleItem.Font = new Font(_toggleItem.Font, FontStyle.Bold);
            _toggleItem.Click += (s, e) => ToggleWorker();

            var openTeacherItem = new ToolStripMenuItem("Открыть кабинет учителя");
            openTeacherItem.Click += (s, e) => Process.Start(_targetUrl + "/teacher");

            var openLogItem = new ToolStripMenuItem("Открыть лог воркера");
            openLogItem.Click += (s, e) =>
            {
                if (!File.Exists(_logFile)) File.WriteAllText(_logFile, "", Encoding.UTF8);
                Process.Start("notepad.exe", "\"" + _logFile + "\"");
            };

            _startupItem = new ToolStripMenuItem("Запускать при входе в Windows")
            {
                CheckOnClick = true,
                Checked = File.Exists(GetStartupShortcutPath()),
            };
            _startupItem.Click += (s, e) => SetStartupShortcut(_startupItem.Checked);

            var exitItem = new ToolStripMenuItem("Выход");
            exitItem.Click += (s, e) => ShutdownAndExit();

            var menu = new ContextMenuStrip();
            menu.Items.Add(_statusItem);
            menu.Items.Add(_toggleItem);
            menu.Items.Add(new ToolStripSeparator());
            menu.Items.Add(openTeacherItem);
            menu.Items.Add(openLogItem);
            menu.Items.Add(_startupItem);
            menu.Items.Add(new ToolStripSeparator());
            menu.Items.Add(exitItem);

            _notifyIcon = new NotifyIcon
            {
                Icon = _icons["stopped"],
                Text = "AnyMath OCR — Выключен",
                ContextMenuStrip = menu,
                Visible = true,
            };
            _notifyIcon.MouseClick += (s, e) =>
            {
                if (e.Button == MouseButtons.Left) ToggleWorker();
            };

            _showEvent = new EventWaitHandle(false, EventResetMode.AutoReset, ShowEventName);
            _signalThread = new Thread(WaitForShowSignal) { IsBackground = true };
            _signalThread.Start();

            _timer = new System.Windows.Forms.Timer { Interval = 1500 };
            _timer.Tick += (s, e) => UpdateUi();
            _timer.Start();

            if (!startPaused) StartWorker();
            UpdateUi();

            _notifyIcon.ShowBalloonTip(
                2500,
                "AnyMath OCR",
                startPaused
                    ? "Иконка в трее. Нажмите левой кнопкой, чтобы включить OCR."
                    : "Локальный OCR-воркер запущен. Левый клик по иконке — пауза/пуск.",
                ToolTipIcon.Info
            );
        }

        private void WaitForShowSignal()
        {
            while (!_exiting)
            {
                if (_showEvent.WaitOne(500) && !_exiting)
                {
                    try
                    {
                        _notifyIcon.ShowBalloonTip(
                            3000,
                            "AnyMath OCR",
                            _statusItem.Text + "\nЛевый клик по иконке Σ в трее — вкл/выкл.",
                            ToolTipIcon.Info
                        );
                    }
                    catch { }
                }
            }
        }

        private string ResolveWorkerDir(string explicitWorkerDir, string exeDir, out string cfgEnvFile)
        {
            cfgEnvFile = "";
            string cfgPath = Path.Combine(exeDir, "config.json");
            string cfgWorkerDir = "";
            if (File.Exists(cfgPath))
            {
                try
                {
                    string raw = File.ReadAllText(cfgPath, Encoding.UTF8);
                    var cfg = _json.Deserialize<Dictionary<string, object>>(raw);
                    object v;
                    if (cfg != null && cfg.TryGetValue("envFile", out v) && v != null)
                    {
                        string ef = Convert.ToString(v).Trim();
                        if (!string.IsNullOrEmpty(ef)) cfgEnvFile = Path.GetFullPath(ef);
                    }
                    if (cfg != null && cfg.TryGetValue("workerDir", out v) && v != null)
                    {
                        string wd = Convert.ToString(v).Trim();
                        if (!string.IsNullOrEmpty(wd)) cfgWorkerDir = Path.GetFullPath(wd);
                    }
                    else if (cfg != null && cfg.TryGetValue("repoRoot", out v) && v != null)
                    {
                        string rr = Convert.ToString(v).Trim();
                        if (!string.IsNullOrEmpty(rr)) cfgWorkerDir = Path.GetFullPath(Path.Combine(rr, "scripts", "ocr-worker"));
                    }
                }
                catch { }
            }

            if (!string.IsNullOrEmpty(explicitWorkerDir))
                return Path.GetFullPath(explicitWorkerDir);
            if (File.Exists(Path.Combine(exeDir, "worker.py")))
                return exeDir;
            if (!string.IsNullOrEmpty(cfgWorkerDir))
                return cfgWorkerDir;

            string envDir = Environment.GetEnvironmentVariable("ANYMATH_OCR_DIR");
            if (!string.IsNullOrEmpty(envDir))
                return Path.GetFullPath(envDir);

            return exeDir;
        }

        private static string ResolvePythonExe(string repoRoot)
        {
            string pyw = Path.Combine(repoRoot, ".venv", "Scripts", "pythonw.exe");
            if (File.Exists(pyw)) return pyw;
            string py = Path.Combine(repoRoot, ".venv", "Scripts", "python.exe");
            if (File.Exists(py)) return py;
            return "pythonw.exe";
        }

        private static Dictionary<string, string> LoadEnvFile(string path)
        {
            var map = new Dictionary<string, string>(StringComparer.OrdinalIgnoreCase);
            if (!File.Exists(path)) return map;
            foreach (string rawLine in File.ReadAllLines(path, Encoding.UTF8))
            {
                string line = rawLine.Trim();
                if (line.Length == 0 || line.StartsWith("#")) continue;
                int idx = line.IndexOf('=');
                if (idx < 1) continue;
                string name = line.Substring(0, idx).Trim();
                string val = line.Substring(idx + 1).Trim().Trim('"', '\'');
                map[name] = val;
            }
            return map;
        }

        private static Icon CreateStateIcon(Color bgColor, Color dotColor, bool showDot)
        {
            const int size = 32;
            using (var bmp = new Bitmap(size, size))
            using (var g = Graphics.FromImage(bmp))
            {
                g.SmoothingMode = SmoothingMode.AntiAlias;
                g.Clear(Color.Transparent);

                using (var bgBrush = new SolidBrush(bgColor))
                using (var path = new GraphicsPath())
                {
                    const int r = 7;
                    const int d = r * 2;
                    path.AddArc(2, 2, d, d, 180, 90);
                    path.AddArc(size - 2 - d, 2, d, d, 270, 90);
                    path.AddArc(size - 2 - d, size - 2 - d, d, d, 0, 90);
                    path.AddArc(2, size - 2 - d, d, d, 90, 90);
                    path.CloseFigure();
                    g.FillPath(bgBrush, path);
                }

                using (var pen = new Pen(Color.FromArgb(248, 250, 252), 2.4f))
                {
                    pen.StartCap = LineCap.Round;
                    pen.EndCap = LineCap.Round;
                    pen.LineJoin = LineJoin.Round;
                    g.DrawLines(pen, new[]
                    {
                        new PointF(21.5f, 9.5f),
                        new PointF(10.5f, 9.5f),
                        new PointF(17.5f, 16.0f),
                        new PointF(10.5f, 22.5f),
                        new PointF(21.5f, 22.5f),
                    });
                }

                if (showDot)
                {
                    using (var ring = new SolidBrush(Color.White))
                    using (var dot = new SolidBrush(dotColor))
                    {
                        g.FillEllipse(ring, 20, 20, 11, 11);
                        g.FillEllipse(dot, 21.5f, 21.5f, 8, 8);
                    }
                }

                IntPtr hIcon = bmp.GetHicon();
                try { return (Icon)Icon.FromHandle(hIcon).Clone(); }
                finally { NativeMethods.DestroyIcon(hIcon); }
            }
        }

        private bool IsWorkerRunning()
        {
            try { return _workerProc != null && !_workerProc.HasExited; }
            catch { return false; }
        }

        private void StopWorker()
        {
            if (_workerProc != null)
            {
                try
                {
                    if (!_workerProc.HasExited)
                    {
                        var psi = new ProcessStartInfo
                        {
                            FileName = "taskkill.exe",
                            Arguments = "/PID " + _workerProc.Id + " /T /F",
                            UseShellExecute = false,
                            CreateNoWindow = true,
                        };
                        using (var kp = Process.Start(psi)) kp.WaitForExit(5000);
                    }
                }
                catch { }
                try { _workerProc.Dispose(); } catch { }
                _workerProc = null;
            }
            try { if (File.Exists(_statusFile)) File.Delete(_statusFile); } catch { }
        }

        private void StartWorker()
        {
            if (IsWorkerRunning()) return;
            if (!File.Exists(_workerScript))
            {
                _notifyIcon.ShowBalloonTip(
                    4000,
                    "AnyMath OCR",
                    "Не найден worker.py: " + _workerScript,
                    ToolTipIcon.Error
                );
                return;
            }
            var envMap = LoadEnvFile(_envFile);
            string secret;
            if (!envMap.TryGetValue("OCR_WORKER_SECRET", out secret) || secret.Length < 32)
            {
                _notifyIcon.ShowBalloonTip(
                    4000,
                    "AnyMath OCR",
                    "Не найден корректный OCR_WORKER_SECRET в .env.ocr-worker",
                    ToolTipIcon.Error
                );
                return;
            }
            string url;
            if (envMap.TryGetValue("ANYMATH_URL", out url) && !string.IsNullOrEmpty(url))
            {
                _targetUrl = url.TrimEnd('/');
            }

            try { if (File.Exists(_statusFile)) File.Delete(_statusFile); } catch { }

            var psi = new ProcessStartInfo
            {
                FileName = _pythonExe,
                Arguments = string.Format("-u \"{0}\" --status-file \"{1}\" --log-file \"{2}\"",
                    _workerScript, _statusFile, _logFile),
                WorkingDirectory = _repoRoot,
                UseShellExecute = false,
                CreateNoWindow = true,
            };
            foreach (var kv in envMap)
            {
                psi.EnvironmentVariables[kv.Key] = kv.Value;
            }
            psi.EnvironmentVariables["PYTHONIOENCODING"] = "utf-8";

            try
            {
                _workerProc = Process.Start(psi);
                _lastJobsDone = 0;
            }
            catch (Exception ex)
            {
                _notifyIcon.ShowBalloonTip(4000, "AnyMath OCR", "Ошибка запуска: " + ex.Message, ToolTipIcon.Error);
            }
        }

        private void ToggleWorker()
        {
            if (IsWorkerRunning()) StopWorker();
            else StartWorker();
            UpdateUi();
        }

        private void UpdateUi()
        {
            bool running = IsWorkerRunning();
            string state = "stopped";
            string detail = "Выключен";
            int jobsDone = _lastJobsDone;

            if (running)
            {
                state = "idle";
                detail = "Запускается…";
                if (File.Exists(_statusFile))
                {
                    try
                    {
                        string raw = File.ReadAllText(_statusFile, Encoding.UTF8);
                        if (!string.IsNullOrEmpty(raw))
                        {
                            var st = _json.Deserialize<Dictionary<string, object>>(raw);
                            object v;
                            if (st != null && st.TryGetValue("state", out v) && v != null)
                            {
                                string sVal = Convert.ToString(v);
                                if (_icons.ContainsKey(sVal)) state = sVal;
                            }
                            if (st != null && st.TryGetValue("detail", out v) && v != null)
                            {
                                string dVal = Convert.ToString(v);
                                if (!string.IsNullOrEmpty(dVal)) detail = dVal;
                            }
                            if (st != null && st.TryGetValue("jobsDone", out v) && v != null)
                            {
                                jobsDone = Convert.ToInt32(v);
                            }
                        }
                    }
                    catch { }
                }
            }
            else if (_workerProc != null)
            {
                int code = 0;
                try { code = _workerProc.ExitCode; } catch { }
                try { _workerProc.Dispose(); } catch { }
                _workerProc = null;
                if (code != 0)
                {
                    state = "error";
                    detail = "Воркер завершился (код " + code + ")";
                }
            }

            if (jobsDone > _lastJobsDone)
            {
                _lastJobsDone = jobsDone;
                _notifyIcon.ShowBalloonTip(
                    3000,
                    "AnyMath OCR",
                    "Распознавание работы завершено (всего за сеанс: " + jobsDone + ").",
                    ToolTipIcon.Info
                );
            }

            if (state != _currentState)
            {
                _currentState = state;
                _notifyIcon.Icon = _icons[state];
            }

            _statusItem.Text = "AnyMath OCR — " + detail;
            _toggleItem.Text = running ? "Выключить OCR" : "Включить OCR";

            string tip = "AnyMath OCR: " + detail;
            if (tip.Length > 63) tip = tip.Substring(0, 62) + "…";
            _notifyIcon.Text = tip;
        }

        private static string GetStartupShortcutPath()
        {
            return Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.Startup), "AnyMath OCR.lnk");
        }

        private void SetStartupShortcut(bool enable)
        {
            string lnk = GetStartupShortcutPath();
            try
            {
                if (enable)
                {
                    string exePath = Application.ExecutablePath;
                    Type shellType = Type.GetTypeFromProgID("WScript.Shell");
                    dynamic shell = Activator.CreateInstance(shellType);
                    dynamic sc = shell.CreateShortcut(lnk);
                    sc.TargetPath = exePath;
                    sc.Arguments = "";
                    sc.WorkingDirectory = _repoRoot;
                    sc.IconLocation = File.Exists(_iconFile) ? _iconFile : exePath;
                    sc.Description = "AnyMath OCR — локальное распознавание домашних работ";
                    sc.Save();
                }
                else if (File.Exists(lnk))
                {
                    File.Delete(lnk);
                }
            }
            catch { }
        }

        private void ShutdownAndExit()
        {
            _exiting = true;
            _timer.Stop();
            StopWorker();
            _notifyIcon.Visible = false;
            _notifyIcon.Dispose();
            foreach (var ic in _icons.Values) { try { ic.Dispose(); } catch { } }
            try { _showEvent.Set(); _showEvent.Dispose(); } catch { }
            ExitThread();
        }
    }

    internal static class Program
    {
        [STAThread]
        private static void Main(string[] args)
        {
            if (NativeMethods.FindWindow("Shell_TrayWnd", null) == IntPtr.Zero)
            {
                return;
            }
            bool createdNew;
            using (var mutex = new Mutex(true, @"Local\AnyMathOcrTrayMutex", out createdNew))
            {
                if (!createdNew)
                {
                    try
                    {
                        using (var ev = EventWaitHandle.OpenExisting(@"Local\AnyMathOcrTrayShowEvent"))
                        {
                            ev.Set();
                        }
                    }
                    catch { }
                    return;
                }

                string workerDir = "";
                string envFile = "";
                bool paused = false;
                for (int i = 0; i < args.Length; i++)
                {
                    if (string.Equals(args[i], "--paused", StringComparison.OrdinalIgnoreCase)) paused = true;
                    else if (string.Equals(args[i], "--worker-dir", StringComparison.OrdinalIgnoreCase) && i + 1 < args.Length)
                    {
                        workerDir = args[++i];
                    }
                    else if (string.Equals(args[i], "--env-file", StringComparison.OrdinalIgnoreCase) && i + 1 < args.Length)
                    {
                        envFile = args[++i];
                    }
                }

                Application.EnableVisualStyles();
                Application.SetCompatibleTextRenderingDefault(false);
                Application.Run(new TrayContext(workerDir, envFile, paused));
            }
        }
    }
}
