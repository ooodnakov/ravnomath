import { useEffect, useMemo, useState } from 'react';
import type { FormEvent, MouseEvent } from 'react';
import {
  ArrowRight,
  BarChart3,
  BookOpen,
  CalendarCheck2,
  Check,
  CheckCircle2,
  ClipboardList,
  FileImage,
  Menu,
  QrCode,
  X,
} from 'lucide-react';
import { MathText } from '../math/MathText';
import { isPlainLeftClick, navigate } from '../navigation';
import { buildAppHref, isExternalAppNavigation } from '../platform/hosts';
import { encodeQrSvg } from '../platform/qr';
import './landing.css';

interface DemoAnnotation {
  id: 1 | 2;
  tone: 'mark' | 'accent';
  xPercent: number;
  yPercent: number;
  label: string;
  comment: string;
}

const DEMO_ANNOTATIONS: readonly DemoAnnotation[] = [
  {
    id: 1,
    tone: 'mark',
    xPercent: 60,
    yPercent: 43,
    label: 'Строка 2 · перенос слагаемого',
    comment:
      'При переносе $3x$ из правой части в левую знак меняется на противоположный: $2x - 3x = 4 + 5$.',
  },
  {
    id: 2,
    tone: 'accent',
    xPercent: 44,
    yPercent: 77,
    label: 'Строка 4 · оформление ответа',
    comment:
      'Деление выполнено верно. После исправления знака в строке 2 получится $-x = 9$, откуда $x = -9$.',
  },
];

const MASTERY_TOPICS = [
  { name: 'Обыкновенные дроби', percent: 92, status: 'Уверенно', due: false },
  { name: 'Линейные уравнения', percent: 84, status: 'Уверенно', due: false },
  { name: 'Квадратные корни', percent: 58, status: 'Пора повторить', due: true },
  { name: 'Планиметрия', percent: 74, status: 'В работе', due: false },
] as const;

type HeroTab = 'sheet' | 'note';
type CheckResult =
  | { state: 'idle' }
  | { state: 'correct'; exact: boolean; raw: string }
  | { state: 'incorrect'; message: string };

function evaluateFraction(numRaw: string, denRaw: string): CheckResult {
  const num = Number(numRaw.trim());
  const den = Number(denRaw.trim());
  if (!Number.isInteger(num) || !Number.isInteger(den) || numRaw.trim() === '' || denRaw.trim() === '') {
    return {
      state: 'incorrect',
      message: 'Введите целые числа в числитель и знаменатель.',
    };
  }
  if (den === 0) {
    return {
      state: 'incorrect',
      message: 'Знаменатель не может быть равен нулю.',
    };
  }
  if (num * 12 === den * 19) {
    const exact = num === 19 && den === 12;
    return { state: 'correct', exact, raw: `${num}/${den}` };
  }
  return {
    state: 'incorrect',
    message:
      'Пока неверно. Приведите дроби к общему знаменателю $12$: $\\frac{3}{4} = \\frac{9}{12}$, $\\frac{5}{6} = \\frac{10}{12}$.',
  };
}

function AppLink({
  path,
  className,
  children,
  onAfterClick,
}: {
  path: string;
  className: string;
  children: React.ReactNode;
  onAfterClick?: () => void;
}) {
  const href = buildAppHref(path);
  const external = isExternalAppNavigation();

  function handleClick(event: MouseEvent<HTMLAnchorElement>) {
    onAfterClick?.();
    if (external) return;
    if (!isPlainLeftClick(event)) return;
    event.preventDefault();
    navigate(path);
  }

  return (
    <a href={href} className={className} onClick={handleClick}>
      {children}
    </a>
  );
}

export function LandingPage() {
  const [menuOpen, setMenuOpen] = useState(false);
  const [heroTab, setHeroTab] = useState<HeroTab>('sheet');
  const [numerator, setNumerator] = useState('19');
  const [denominator, setDenominator] = useState('12');
  const [checkResult, setCheckResult] = useState<CheckResult>({ state: 'idle' });
  const [activeAnn, setActiveAnn] = useState<1 | 2>(1);

  const qrData = useMemo(() => encodeQrSvg('https://app.legacy.example.com/upload/demo', 3), []);

  useEffect(() => {
    document.title = 'Математика — учебный план, тетрадь с формулами и проверка решений';
    return () => {
      document.title = 'Математика';
    };
  }, []);

  useEffect(() => {
    if (!menuOpen) return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') setMenuOpen(false);
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [menuOpen]);

  function handleCheck(event: FormEvent) {
    event.preventDefault();
    setCheckResult(evaluateFraction(numerator, denominator));
  }

  function applySample(n: string, d: string) {
    setNumerator(n);
    setDenominator(d);
    setCheckResult(evaluateFraction(n, d));
  }

  return (
    <div className="lp-shell">
      <a className="skip-link" href="#lp-main">
        Перейти к содержанию
      </a>

      <header className="lp-header">
        <div className="lp-wrap">
          <div className="lp-header__inner">
            <a className="wordmark" href="#lp-top" aria-label="Математика — наверх">
              <span className="wordmark__mark" aria-hidden="true" />
              <span>Математика</span>
            </a>

            <nav className="lp-nav" aria-label="Разделы страницы">
              <a className="lp-nav__link" href="#student-desk">
                Рабочий стол
              </a>
              <a className="lp-nav__link" href="#photo-review">
                Проверка фото
              </a>
              <a className="lp-nav__link" href="#mastery-tools">
                Повторение и план
              </a>
              <a className="lp-nav__link" href="#start-paths">
                Как начать
              </a>
            </nav>

            <div className="lp-header__actions">
              <AppLink path="/login" className="btn btn--quiet lp-header__login lp-btn-step">
                Войти
              </AppLink>
              <AppLink path="/" className="btn lp-header__cta lp-btn-step">
                Открыть платформу
              </AppLink>
              <button
                type="button"
                className="lp-menu-toggle"
                aria-expanded={menuOpen}
                aria-controls="lp-mobile-menu"
                aria-label={menuOpen ? 'Закрыть меню' : 'Открыть меню'}
                onClick={() => setMenuOpen((prev) => !prev)}
              >
                {menuOpen ? <X size={20} aria-hidden="true" /> : <Menu size={20} aria-hidden="true" />}
              </button>
            </div>
          </div>
        </div>

        {menuOpen ? (
          <div id="lp-mobile-menu" className="lp-mobile-drawer">
            <div className="lp-wrap">
              <nav className="lp-mobile-drawer__list" aria-label="Мобильная навигация">
                <a
                  className="lp-mobile-drawer__link"
                  href="#student-desk"
                  onClick={() => setMenuOpen(false)}
                >
                  Рабочий стол ученика
                </a>
                <a
                  className="lp-mobile-drawer__link"
                  href="#photo-review"
                  onClick={() => setMenuOpen(false)}
                >
                  Проверка фото тетради
                </a>
                <a
                  className="lp-mobile-drawer__link"
                  href="#mastery-tools"
                  onClick={() => setMenuOpen(false)}
                >
                  Повторение и учебный план
                </a>
                <a
                  className="lp-mobile-drawer__link"
                  href="#start-paths"
                  onClick={() => setMenuOpen(false)}
                >
                  Как начать
                </a>
              </nav>
              <div className="lp-mobile-drawer__actions">
                <AppLink
                  path="/"
                  className="btn btn--block"
                  onAfterClick={() => setMenuOpen(false)}
                >
                  Открыть платформу
                </AppLink>
                <AppLink
                  path="/login"
                  className="btn btn--secondary btn--block"
                  onAfterClick={() => setMenuOpen(false)}
                >
                  Войти в кабинет
                </AppLink>
              </div>
            </div>
          </div>
        ) : null}
      </header>

      <main id="lp-main">
        {/* Screen 1: Hero */}
        <section id="lp-top" className="lp-hero" aria-labelledby="lp-hero-title">
          <div className="lp-wrap">
            <div className="lp-hero__grid">
              <div className="lp-hero__copy">
                <span className="lp-kicker">
                  <span className="lp-kicker__dot" aria-hidden="true" />
                  Учебная платформа по математике · 5–11 класс
                </span>

                <h1 id="lp-hero-title" className="lp-hero__title">
                  Задачи, конспекты и проверка тетрадей в одном рабочем пространстве
                </h1>

                <p className="lp-hero__lead">
                  Ученик решает задания в браузере или фотографирует решение с телефона по QR-коду.
                  Преподаватель ставит пометки прямо на снимке тетради, а повторение тем строится по
                  алгоритму FSRS.
                </p>

                <div className="lp-hero__actions">
                  <AppLink path="/" className="btn lp-btn-step">
                    Открыть платформу
                    <ArrowRight size={17} aria-hidden="true" />
                  </AppLink>
                  <AppLink path="/notes" className="btn btn--secondary lp-btn-step">
                    Открыть конспекты
                  </AppLink>
                </div>

                <div className="lp-hero__facts">
                  <span className="lp-hero__fact">
                    <Check size={15} aria-hidden="true" />
                    Открытые работы и конспекты без регистрации
                  </span>
                  <span className="lp-hero__fact">
                    <Check size={15} aria-hidden="true" />
                    Личный кабинет по приглашению преподавателя
                  </span>
                </div>
              </div>

              <div className="lp-hero__visual">
                <div className="lp-app-frame" aria-label="Интерактивный пример рабочей тетради">
                  <div className="lp-app-frame__bar">
                    <div className="lp-app-frame__tabs" role="tablist" aria-label="Вкладки тетради">
                      <button
                        type="button"
                        role="tab"
                        aria-selected={heroTab === 'sheet'}
                        className={`lp-tab${heroTab === 'sheet' ? ' lp-tab--active' : ''}`}
                        onClick={() => setHeroTab('sheet')}
                      >
                        <ClipboardList size={15} aria-hidden="true" />
                        Дроби и уравнения
                      </button>
                      <button
                        type="button"
                        role="tab"
                        aria-selected={heroTab === 'note'}
                        className={`lp-tab${heroTab === 'note' ? ' lp-tab--active' : ''}`}
                        onClick={() => setHeroTab('note')}
                      >
                        <BookOpen size={15} aria-hidden="true" />
                        Конспект · Дроби
                      </button>
                    </div>
                    <span className="lp-app-frame__host">app.legacy.example.com</span>
                  </div>

                  <div className="lp-sheet-body">
                    {heroTab === 'sheet' ? (
                      <>
                        <div className="lp-problem">
                          <span className="lp-problem__num" aria-hidden="true">
                            01
                          </span>
                          <div className="lp-problem__content">
                            <div className="lp-problem__head">
                              <span className="topic-tag">Обыкновенные дроби</span>
                              <span className="meta">Автопроверка дроби</span>
                            </div>

                            <p className="lp-problem__prompt">
                              <MathText text="Вычислите сумму $\frac{3}{4} + \frac{5}{6}$ и запишите результат обыкновенной дробью." />
                            </p>

                            <form className="lp-frac-form" onSubmit={handleCheck}>
                              <div className="lp-frac-input">
                                <label className="sr-only" htmlFor="lp-demo-num">
                                  Числитель
                                </label>
                                <input
                                  id="lp-demo-num"
                                  className="lp-frac-input__box"
                                  inputMode="numeric"
                                  value={numerator}
                                  onChange={(e) => {
                                    setNumerator(e.target.value);
                                    setCheckResult({ state: 'idle' });
                                  }}
                                />
                                <span className="lp-frac-input__bar" aria-hidden="true" />
                                <label className="sr-only" htmlFor="lp-demo-den">
                                  Знаменатель
                                </label>
                                <input
                                  id="lp-demo-den"
                                  className="lp-frac-input__box"
                                  inputMode="numeric"
                                  value={denominator}
                                  onChange={(e) => {
                                    setDenominator(e.target.value);
                                    setCheckResult({ state: 'idle' });
                                  }}
                                />
                              </div>

                              <div className="lp-frac-controls">
                                <div className="lp-quick-row">
                                  <button type="submit" className="btn lp-btn-step">
                                    Проверить ответ
                                  </button>
                                  <button
                                    type="button"
                                    className="lp-chip-btn"
                                    onClick={() => applySample('38', '24')}
                                  >
                                    38/24
                                  </button>
                                  <button
                                    type="button"
                                    className="lp-chip-btn"
                                    onClick={() => applySample('8', '10')}
                                  >
                                    8/10
                                  </button>
                                </div>
                              </div>
                            </form>

                            {checkResult.state === 'correct' ? (
                              <div className="lp-feedback lp-feedback--ok" role="status">
                                <CheckCircle2 size={17} aria-hidden="true" />
                                <span>
                                  {checkResult.exact ? (
                                    <MathText text="Верно. Ответ $\frac{19}{12}$ засчитан." />
                                  ) : (
                                    <MathText
                                      text={`Верно. Запись $${checkResult.raw.replace('/', '\\over ')}$ равна $\\frac{19}{12}$ — проверка учитывает эквивалентные дроби.`}
                                    />
                                  )}
                                </span>
                              </div>
                            ) : null}

                            {checkResult.state === 'incorrect' ? (
                              <div className="lp-feedback lp-feedback--err" role="status">
                                <MathText text={checkResult.message} />
                              </div>
                            ) : null}
                          </div>
                        </div>

                        <div className="lp-problem">
                          <span className="lp-problem__num" aria-hidden="true">
                            02
                          </span>
                          <div className="lp-problem__content">
                            <div className="lp-problem__head">
                              <span className="topic-tag">Квадратные уравнения</span>
                              <span className="meta">Развёрнутое решение · до 3 баллов</span>
                            </div>
                            <p className="lp-problem__prompt">
                              <MathText text="Решите уравнение $2x^2 - 7x + 3 = 0$ и прикрепите фотографию решения." />
                            </p>
                            <div className="lp-attachment-row">
                              <span className="lp-attachment-row__file">
                                <FileImage size={16} aria-hidden="true" />
                                tetrad_02.jpg · 412 КБ
                              </span>
                              <span className="lp-pill-status lp-pill-status--success">
                                <QrCode size={13} aria-hidden="true" />
                                Загружено по QR
                              </span>
                            </div>
                          </div>
                        </div>
                      </>
                    ) : (
                      <div className="lp-note-preview">
                        <div className="lp-problem__head">
                          <span className="topic-tag">Обыкновенные дроби</span>
                          <span className="lp-pill-status lp-pill-status--success">Изучено</span>
                        </div>
                        <h3 className="lp-note-preview__title">
                          Сложение дробей с разными знаменателями
                        </h3>
                        <div className="lp-callout">
                          <span className="lp-callout__label">Правило</span>
                          <MathText text="Чтобы сложить дроби с разными знаменателями, их приводят к общему знаменателю, а затем складывают числители: $$\frac{a}{b} + \frac{c}{d} = \frac{ad + bc}{bd}$$" />
                        </div>
                        <p className="lp-problem__prompt">
                          <MathText text="Пример: наименьший общий знаменатель для $4$ и $6$ равен $12$, поэтому $\frac{3}{4} + \frac{5}{6} = \frac{9}{12} + \frac{10}{12} = \frac{19}{12}$." />
                        </p>
                        <div>
                          <button
                            type="button"
                            className="btn btn--secondary lp-btn-step"
                            onClick={() => setHeroTab('sheet')}
                          >
                            Вернуться к заданию
                          </button>
                        </div>
                      </div>
                    )}
                  </div>
                </div>
              </div>
            </div>
          </div>
        </section>

        {/* Screen 2: Student Study Workbench & QR Upload */}
        <section id="student-desk" className="lp-section lp-section--surface" aria-labelledby="lp-desk-title">
          <div className="lp-wrap">
            <div className="lp-section__head">
              <h2 id="lp-desk-title" className="lp-section__title">
                Учебный план, конспект и тетрадь рядом на одном экране
              </h2>
              <p className="lp-section__lead">
                Вместо файлов в чатах и потерянных фотографий все задания, черновики и теория собраны
                в одном рабочем окне со вкладками и деревом тем.
              </p>
            </div>

            <div className="lp-split">
              <div className="lp-workbench-mock" aria-label="Схема рабочего стола ученика">
                <div className="lp-wb-rail">
                  <div className="lp-wb-rail__brand">
                    <span className="wordmark__mark" aria-hidden="true" />
                    <span>Математика</span>
                  </div>
                  <div className="lp-wb-rail__group">
                    <span className="lp-wb-rail__item">
                      <CalendarCheck2 size={14} aria-hidden="true" />
                      Учебный план
                    </span>
                    <span className="lp-wb-rail__item">
                      <BarChart3 size={14} aria-hidden="true" />
                      Освоение тем
                    </span>
                    <span className="lp-wb-rail__item lp-wb-rail__item--active">
                      <ClipboardList size={14} aria-hidden="true" />
                      Задания
                    </span>
                    <span className="lp-wb-rail__item">
                      <BookOpen size={14} aria-hidden="true" />
                      Конспекты
                    </span>
                  </div>
                  <div className="lp-wb-rail__topics">
                    <span>Обыкновенные дроби</span>
                    <span>Квадратные корни</span>
                    <span>Линейные уравнения</span>
                    <span>Планиметрия</span>
                  </div>
                </div>

                <div className="lp-wb-panes">
                  <div className="lp-wb-pane">
                    <div className="lp-wb-pane__top">
                      <span>Конспект рядом</span>
                      <span className="lp-pill-status lp-pill-status--success">Изучено</span>
                    </div>
                    <h3 className="lp-wb-pane__title">Свойства квадратного корня</h3>
                    <div className="lp-callout">
                      <span className="lp-callout__label">Правило</span>
                      <MathText text="Для $a \ge 0$ и $b \ge 0$ выполняется $\sqrt{a \cdot b} = \sqrt{a} \cdot \sqrt{b}$." />
                    </div>
                    <p className="meta">
                      Теория открывается в соседней панели, чтобы не переключаться во время решения.
                    </p>
                  </div>

                  <div className="lp-wb-pane">
                    <div className="lp-wb-pane__top">
                      <span>Камера телефона</span>
                      <span className="lp-pill-status lp-pill-status--accent">15 мин</span>
                    </div>
                    <h3 className="lp-wb-pane__title">Загрузка по QR-коду</h3>
                    <div className="lp-qr-box" aria-hidden="true">
                      <svg
                        viewBox={`0 0 ${qrData.viewBoxSize} ${qrData.viewBoxSize}`}
                        shapeRendering="crispEdges"
                      >
                        <rect width={qrData.viewBoxSize} height={qrData.viewBoxSize} fill="#ffffff" />
                        <path d={qrData.path} fill="#151b20" />
                      </svg>
                    </div>
                    <p className="meta">
                      Снимок тетради появляется в черновике на компьютере через 3 секунды без входа на
                      телефоне.
                    </p>
                  </div>
                </div>
              </div>

              <ol className="lp-steps-list">
                <li className="lp-step-row">
                  <span className="lp-step-row__num">01</span>
                  <div>
                    <h3 className="lp-step-row__title">Автосохранение черновиков и самооценка</h3>
                    <p className="lp-step-row__text">
                      Ответы, открытые подсказки и отметка «решил сам», «с подсказкой» или «не
                      получилось» сохраняются на сервере. Вопрос можно пропустить без блокировки сдачи.
                    </p>
                  </div>
                </li>
                <li className="lp-step-row">
                  <span className="lp-step-row__num">02</span>
                  <div>
                    <h3 className="lp-step-row__title">Режим двух панелей на широком экране</h3>
                    <p className="lp-step-row__text">
                      Держите конспект с формулами KaTeX слева, а бланк домашнего задания справа.
                      Открытые вкладки сохраняются между визитами.
                    </p>
                  </div>
                </li>
                <li className="lp-step-row">
                  <span className="lp-step-row__num">03</span>
                  <div>
                    <h3 className="lp-step-row__title">Фото тетради с телефона по одноразовому QR</h3>
                    <p className="lp-step-row__text">
                      Для развёрнутых задач поддерживаются JPEG, PNG, WebP и PDF до 10 МБ. Телефон
                      загружает снимок напрямую в черновик задания.
                    </p>
                  </div>
                </li>
              </ol>
            </div>
          </div>
        </section>

        {/* Screen 3: Interactive Teacher Photo Review Workbench */}
        <section id="photo-review" className="lp-section lp-section--paper" aria-labelledby="lp-review-title">
          <div className="lp-wrap">
            <div className="lp-section__head">
              <h2 id="lp-review-title" className="lp-section__title">
                Проверка рукописных решений с пометками прямо на снимке
              </h2>
              <p className="lp-section__lead">
                Преподаватель отмечает ошибку точкой или рамкой поверх фотографии тетради, пишет
                формульный комментарий и при необходимости возвращает работу на доработку. Нажмите на
                маркеры 1 и 2, чтобы посмотреть связь с комментариями.
              </p>
            </div>

            <div className="lp-review-board">
              <div className="lp-review-photo-pane">
                <div className="lp-review-photo-bar">
                  <span>tetrad_uravnenie.jpg · Попытка 1</span>
                  <span className="meta">2 пометки на листе</span>
                </div>

                <div className="lp-notebook-canvas">
                  <svg
                    className="lp-notebook-svg"
                    viewBox="0 0 600 360"
                    role="img"
                    aria-label="Лист тетради с решением линейного уравнения и двумя пометками преподавателя"
                  >
                    <defs>
                      <pattern id="lp-grid" width="24" height="24" patternUnits="userSpaceOnUse">
                        <path
                          d="M 24 0 L 0 0 0 24"
                          fill="none"
                          stroke="#d9e2ea"
                          strokeWidth="1"
                        />
                      </pattern>
                    </defs>
                    <rect width="600" height="360" fill="#ffffff" />
                    <rect width="600" height="360" fill="url(#lp-grid)" />
                    <line x1="56" y1="0" x2="56" y2="360" stroke="#efc2c2" strokeWidth="1.5" />

                    {/* Worked student solution lines */}
                    <text x="82" y="56" fill="#46535c" fontFamily="Literata, Georgia, serif" fontSize="16">
                      Задание 2. Решите уравнение:
                    </text>
                    <text x="82" y="106" fill="#151b20" fontFamily="Literata, Georgia, serif" fontSize="24">
                      2x − 5 = 3x + 4
                    </text>
                    <text x="82" y="162" fill="#151b20" fontFamily="Literata, Georgia, serif" fontSize="24">
                      2x + 3x = 4 + 5
                    </text>
                    <text x="82" y="220" fill="#151b20" fontFamily="Literata, Georgia, serif" fontSize="24">
                      5x = 9
                    </text>
                    <text x="82" y="280" fill="#151b20" fontFamily="Literata, Georgia, serif" fontSize="24">
                      x = 1,8
                    </text>

                    {/* Teacher SVG rect annotation on sign error + clean margin leader */}
                    <rect
                      x="114"
                      y="134"
                      width="62"
                      height="38"
                      rx="6"
                      fill={activeAnn === 1 ? 'rgba(214, 69, 69, 0.14)' : 'rgba(214, 69, 69, 0.07)'}
                      stroke="#d64545"
                      strokeWidth={activeAnn === 1 ? '2.5' : '1.75'}
                      strokeDasharray={activeAnn === 1 ? undefined : '5 3'}
                    />
                    <path
                      d="M 145 134 L 145 122 L 320 122 L 352 146"
                      fill="none"
                      stroke="#d64545"
                      strokeWidth={activeAnn === 1 ? '2' : '1.5'}
                      strokeDasharray="4 3"
                    />

                    {/* Subtle box on final step + clean margin leader */}
                    <rect
                      x="74"
                      y="252"
                      width="102"
                      height="40"
                      rx="6"
                      fill={activeAnn === 2 ? 'rgba(31, 79, 216, 0.12)' : 'rgba(31, 79, 216, 0.05)'}
                      stroke="#1f4fd8"
                      strokeWidth={activeAnn === 2 ? '2.25' : '1.5'}
                    />
                    <line
                      x1="176"
                      y1="276"
                      x2="250"
                      y2="276"
                      stroke="#1f4fd8"
                      strokeWidth={activeAnn === 2 ? '2' : '1.5'}
                      strokeDasharray="4 3"
                    />
                  </svg>

                  {DEMO_ANNOTATIONS.map((ann) => (
                    <button
                      key={ann.id}
                      type="button"
                      className={`lp-pin-hotspot${activeAnn === ann.id ? ' lp-pin-hotspot--active' : ''}`}
                      style={{ left: `${ann.xPercent}%`, top: `${ann.yPercent}%` }}
                      aria-label={`Пометка ${ann.id}: ${ann.label}`}
                      aria-pressed={activeAnn === ann.id}
                      onClick={() => setActiveAnn(ann.id)}
                    >
                      <span
                        className={`lp-pin-badge lp-pin-badge--${ann.tone}`}
                        aria-hidden="true"
                      >
                        {ann.id}
                      </span>
                    </button>
                  ))}
                </div>
              </div>

              <div className="lp-review-side">
                <div className="lp-review-side__top">
                  <div>
                    <h3 className="lp-review-side__title">Линейные уравнения · Задача 2</h3>
                    <span className="meta">Оценка по критериям: 1 из 3 баллов</span>
                  </div>
                  <span className="lp-pill-status lp-pill-status--warn">На доработку</span>
                </div>

                <div className="lp-ann-list">
                  {DEMO_ANNOTATIONS.map((ann) => (
                    <button
                      key={ann.id}
                      type="button"
                      className={`lp-ann-item${
                        activeAnn === ann.id ? ` lp-ann-item--active lp-ann-item--${ann.tone}` : ''
                      }`}
                      aria-pressed={activeAnn === ann.id}
                      onClick={() => setActiveAnn(ann.id)}
                    >
                      <span
                        className={`lp-ann-item__num lp-ann-item__num--${ann.tone}`}
                        aria-hidden="true"
                      >
                        {ann.id}
                      </span>
                      <span className="lp-ann-item__body">
                        <span className="lp-ann-item__meta">{ann.label}</span>
                        <span>
                          <MathText text={ann.comment} />
                        </span>
                      </span>
                    </button>
                  ))}
                </div>

                <div className="lp-verdict-strip" aria-label="Варианты вердикта преподавателя">
                  <span className="lp-verdict-pill">Верно</span>
                  <span className="lp-verdict-pill">Частично</span>
                  <span className="lp-verdict-pill">Неверно</span>
                  <span className="lp-verdict-pill lp-verdict-pill--selected">На доработку</span>
                </div>

                <div className="lp-kbd-row">
                  <span>Переход по задачам в проверке:</span>
                  <kbd className="lp-kbd">J</kbd>
                  <kbd className="lp-kbd">K</kbd>
                  <span>· повторная попытка сохраняет историю прошлых пометок</span>
                </div>
              </div>
            </div>
          </div>
        </section>

        {/* Screen 4: FSRS Mastery, Curriculum/Bank, Markdown + MCP */}
        <section id="mastery-tools" className="lp-section lp-section--surface" aria-labelledby="lp-tools-title">
          <div className="lp-wrap">
            <div className="lp-section__head">
              <h2 id="lp-tools-title" className="lp-section__title">
                Повторение тем по FSRS, банк задач и конспекты в Markdown
              </h2>
              <p className="lp-section__lead">
                Результаты автопроверки и оценки преподавателя обновляют карту владения темами, а все
                курсы, планы и задания хранятся в одной структурированной базе.
              </p>
            </div>

            <div className="lp-grid-3">
              <article className="lp-card">
                <div className="lp-card__head">
                  <h3 className="lp-card__title">Карта владения темами</h3>
                  <p className="lp-card__text">
                    Для каждой темы считаются стабильность памяти и срок следующего повторения по
                    FSRS. Ученик и преподаватель видят, где пробелы.
                  </p>
                </div>

                <div className="lp-mastery-list" aria-label="Пример прогресса по темам">
                  {MASTERY_TOPICS.map((topic) => (
                    <div key={topic.name} className="lp-mastery-row">
                      <div className="lp-mastery-row__top">
                        <span className="lp-mastery-row__name">{topic.name}</span>
                        <span
                          className={`lp-mastery-row__val${topic.due ? ' lp-mastery-row__val--due' : ''}`}
                        >
                          {topic.percent}% · {topic.status}
                        </span>
                      </div>
                      <div className="lp-bar-track">
                        <div
                          className={`lp-bar-fill${topic.due ? ' lp-bar-fill--warn' : ''}`}
                          style={{ width: `${topic.percent}%` }}
                        />
                      </div>
                    </div>
                  ))}
                </div>
              </article>

              <article className="lp-card">
                <div className="lp-card__head">
                  <h3 className="lp-card__title">Учебный план и банк задач</h3>
                  <p className="lp-card__text">
                    Преподаватель собирает индивидуальный план из уроков, заданий с дедлайнами и
                    рубежных проверок, подбирая задачи по теме и сложности 1–5.
                  </p>
                </div>

                <div className="lp-plan-preview" aria-label="Пример пунктов учебного плана">
                  <div className="lp-plan-item">
                    <span className="lp-plan-item__left">
                      <CheckCircle2 size={16} color="var(--success)" aria-hidden="true" />
                      <span>Урок · Основное свойство дроби</span>
                    </span>
                    <span className="lp-plan-item__tag">Изучено</span>
                  </div>
                  <div className="lp-plan-item">
                    <span className="lp-plan-item__left">
                      <ClipboardList size={16} color="var(--accent)" aria-hidden="true" />
                      <span>Задание · Сложение дробей (6 задач)</span>
                    </span>
                    <span className="lp-plan-item__tag">В работе</span>
                  </div>
                  <div className="lp-plan-item">
                    <span className="lp-plan-item__left">
                      <CalendarCheck2 size={16} color="var(--ink-3)" aria-hidden="true" />
                      <span>Рубеж · Контрольная по дробям</span>
                    </span>
                    <span className="lp-plan-item__tag">Сложность 3/5</span>
                  </div>
                </div>
              </article>

              <article className="lp-card">
                <div className="lp-card__head">
                  <h3 className="lp-card__title">Конспекты в KaTeX и MCP</h3>
                  <p className="lp-card__text">
                    Конспекты пишутся на Markdown с блоками «Правило», «Пример» и «Важно», таблицами и
                    формулами. К платформе подключается MCP-ассистент с 17 инструментами.
                  </p>
                </div>

                <div className="lp-md-preview">
                  <pre className="lp-md-code">{`> **Правило.** Дискриминант:\n> $$D = b^2 - 4ac$$`}</pre>
                  <div className="lp-callout">
                    <span className="lp-callout__label">Правило</span>
                    <MathText text="Дискриминант квадратного уравнения: $$D = b^2 - 4ac$$" />
                  </div>
                  <div className="lp-mcp-meta">
                    <span>Персональные MCP-токены</span>
                    <span className="meta">17 инструментов</span>
                  </div>
                </div>
              </article>
            </div>
          </div>
        </section>

        {/* Screen 5: Start paths + Closing band */}
        <section id="start-paths" className="lp-section lp-section--paper" aria-labelledby="lp-start-title">
          <div className="lp-wrap">
            <div className="lp-section__head">
              <h2 id="lp-start-title" className="lp-section__title">
                Два сценария входа в платформу
              </h2>
              <p className="lp-section__lead">
                Базовые задания и конспекты открыты сразу. Персональный план, загрузка фотографий
                тетради и проверка преподавателя доступны после входа по приглашению.
              </p>
            </div>

            <div className="lp-paths-grid">
              <article className="lp-path-card">
                <div>
                  <h3 className="lp-path-card__title">Ученику</h3>
                  <p className="lp-path-card__text">
                    Откройте тренажёр и конспекты прямо сейчас или войдите в свой кабинет, чтобы
                    видеть личный план, загружать фото тетради с телефона и разбирать пометки
                    преподавателя.
                  </p>
                </div>
                <div className="lp-path-card__actions">
                  <AppLink path="/" className="btn lp-btn-step">
                    Открыть задания
                  </AppLink>
                  <AppLink path="/notes" className="btn btn--secondary lp-btn-step">
                    Читать конспекты
                  </AppLink>
                </div>
              </article>

              <article className="lp-path-card">
                <div>
                  <h3 className="lp-path-card__title">Преподавателю</h3>
                  <p className="lp-path-card__text">
                    Управляйте курсами и банком задач, назначайте работы с ограничением попыток,
                    проверяйте рукописные решения в сплит-режиме и отправляйте ученикам ссылки-инвайты.
                  </p>
                </div>
                <div className="lp-path-card__actions">
                  <AppLink path="/teacher" className="btn lp-btn-step">
                    Открыть кабинет преподавателя
                  </AppLink>
                  <AppLink path="/login" className="btn btn--secondary lp-btn-step">
                    Войти в аккаунт
                  </AppLink>
                </div>
              </article>
            </div>

            <div className="lp-close-sheet">
              <div className="lp-close-sheet__copy">
                <h2 className="lp-close-sheet__title">
                  Рабочее пространство открыто на app.legacy.example.com
                </h2>
                <p className="lp-close-sheet__text">
                  Переходите к задачам, конспектам с формулами или в личный кабинет.
                </p>
              </div>
              <div className="lp-close-sheet__actions">
                <AppLink path="/" className="btn lp-btn-step">
                  Открыть платформу
                  <ArrowRight size={17} aria-hidden="true" />
                </AppLink>
                <AppLink path="/login" className="btn btn--secondary lp-btn-step">
                  Войти
                </AppLink>
              </div>
            </div>
          </div>
        </section>
      </main>

      <footer className="lp-footer">
        <div className="lp-wrap">
          <div className="lp-footer__inner">
            <div className="lp-footer__brand">
              <a className="wordmark" href="#lp-top">
                <span className="wordmark__mark" aria-hidden="true" />
                <span>Математика</span>
              </a>
              <span className="lp-footer__note">legacy.example.com · учебная платформа</span>
            </div>

            <nav className="lp-footer__links" aria-label="Ссылки платформы">
              <AppLink path="/" className="lp-footer__link">
                Платформа
              </AppLink>
              <AppLink path="/notes" className="lp-footer__link">
                Конспекты
              </AppLink>
              <AppLink path="/login" className="lp-footer__link">
                Вход
              </AppLink>
              <AppLink path="/teacher" className="lp-footer__link">
                Преподавателю
              </AppLink>
              <AppLink path="/admin" className="lp-footer__link">
                Администрирование
              </AppLink>
            </nav>
          </div>
        </div>
      </footer>
    </div>
  );
}
