import { useEffect } from 'react';
import type { MouseEvent, ReactNode } from 'react';
import { ArrowLeft } from 'lucide-react';
import { isPlainLeftClick, navigate } from '../navigation';
import {
  buildAppHref,
  getConfiguredAppHost,
  getConfiguredSupportEmail,
  getDisplayLandingHost,
  isExternalAppNavigation,
  isLocalHostname,
} from '../platform/hosts';
import './landing.css';

function LocalLink({
  to,
  className,
  children,
}: {
  to: string;
  className: string;
  children: ReactNode;
}) {
  function handleClick(event: MouseEvent<HTMLAnchorElement>) {
    if (!isPlainLeftClick(event)) return;
    event.preventDefault();
    navigate(to);
  }

  return (
    <a href={to} className={className} onClick={handleClick}>
      {children}
    </a>
  );
}

function AppLink({
  path,
  className,
  children,
}: {
  path: string;
  className: string;
  children: ReactNode;
}) {
  const href = buildAppHref(path);
  const external = isExternalAppNavigation();

  function handleClick(event: MouseEvent<HTMLAnchorElement>) {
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

function LegalShell({
  title,
  kicker,
  updatedAt,
  children,
}: {
  title: string;
  kicker: string;
  updatedAt: string;
  children: ReactNode;
}) {
  const landingHost = getDisplayLandingHost();
  const isLocalHost = isLocalHostname(landingHost.split(':')[0] || '');

  useEffect(() => {
    document.title = `${title} — Математика`;
    return () => {
      document.title = 'Математика';
    };
  }, [title]);

  return (
    <div className="lp-shell">
      <a className="skip-link" href="#legal-main">
        Перейти к тексту документа
      </a>

      <header className="lp-header">
        <div className="lp-wrap">
          <div className="lp-header__inner">
            <LocalLink to="/" className="wordmark">
              <span className="wordmark__mark" aria-hidden="true" />
              <span>Математика</span>
            </LocalLink>

            <div className="lp-header__actions">
              <LocalLink to="/try" className="btn btn--quiet lp-header__secondary lp-btn-step">
                Попробовать урок
              </LocalLink>
              <AppLink path="/login" className="btn btn--secondary lp-btn-step">
                Войти
              </AppLink>
            </div>
          </div>
        </div>
      </header>

      <main id="legal-main" className="lp-legal-main">
        <div className="lp-wrap">
          <div className="lp-legal-back">
            <LocalLink to="/" className="btn btn--quiet lp-btn-step">
              <ArrowLeft size={16} aria-hidden="true" />
              <span>На главную</span>
            </LocalLink>
          </div>

          <article className="sheet lp-legal-sheet">
            <header className="lp-legal-head">
              <h1 className="lp-legal-title">{title}</h1>
              <p className="meta">
                {kicker} · редакция от {updatedAt}
                {!isLocalHost ? ` · ${landingHost}` : ''}
              </p>
            </header>

            <div className="lp-legal-body">{children}</div>
          </article>
        </div>
      </main>

      <footer className="lp-footer">
        <div className="lp-wrap">
          <div className="lp-footer__inner">
            <div className="lp-footer__brand">
              <LocalLink to="/" className="wordmark">
                <span className="wordmark__mark" aria-hidden="true" />
                <span>Математика</span>
              </LocalLink>
              <span className="lp-footer__note">
                {isLocalHost ? 'Правовая информация' : `${landingHost} · правовая информация`}
              </span>
            </div>

            <nav className="lp-footer__links" aria-label="Правовые ссылки">
              <LocalLink to="/" className="lp-footer__link">
                Главная
              </LocalLink>
              <LocalLink to="/try" className="lp-footer__link">
                Попробовать урок
              </LocalLink>
              <LocalLink to="/privacy" className="lp-footer__link">
                Конфиденциальность
              </LocalLink>
              <LocalLink to="/terms" className="lp-footer__link">
                Условия
              </LocalLink>
            </nav>
          </div>
        </div>
      </footer>
    </div>
  );
}

function buildPublicHostsLabel(landingHost: string, appHost: string): ReactNode {
  const publicHosts = Array.from(
    new Set(
      [landingHost, appHost].filter(
        (host) => Boolean(host) && !isLocalHostname(host.split(':')[0] || ''),
      ),
    ),
  );
  if (publicHosts.length === 0) return null;
  if (publicHosts.length === 1) return <span translate="no">{publicHosts[0]}</span>;
  return (
    <>
      <span translate="no">{publicHosts[0]}</span> и <span translate="no">{publicHosts[1]}</span>
    </>
  );
}

export function PrivacyPolicyPage() {
  const landingHost = getDisplayLandingHost();
  const appHost = getConfiguredAppHost();
  const supportEmail = getConfiguredSupportEmail();
  const hostsLabel = buildPublicHostsLabel(landingHost, appHost);

  return (
    <LegalShell
      title="Политика конфиденциальности"
      kicker="Обработка персональных данных · 152-ФЗ"
      updatedAt="2026 года"
    >
      <section className="lp-legal-section">
        <h2>1. Общие положения</h2>
        <p>
          Настоящая Политика конфиденциальности определяет порядок обработки и защиты персональных
          данных пользователей учебной платформы «Математика»
          {hostsLabel ? <>, доступной по адресу {hostsLabel},</> : null} в соответствии с
          Федеральным законом от 27.07.2006 № 152-ФЗ «О персональных данных».
        </p>
        <p>
          Используя платформу, создавая учётную запись или загружая учебные материалы, пользователь
          подтверждает ознакомление с условиями настоящей Политики.
        </p>
      </section>

      <section className="lp-legal-section">
        <h2>2. Какие данные мы обрабатываем</h2>
        <ul>
          <li>
            <strong>Данные профиля:</strong> имя и фамилия, электронная почта, класс обучения,
            часовой пояс и выбранная грамматическая форма интерфейса самопроверки.
          </li>
          <li>
            <strong>Учебные материалы:</strong> черновики и сданные ответы на задания, личные
            заметки в уроках, история прогресса и интервального повторения тем (FSRS), а также
            фотографии и PDF-файлы рукописных решений, добровольно загружаемые пользователем.
          </li>
          <li>
            <strong>Привязка Telegram (по желанию):</strong> числовой идентификатор Telegram и имя
            пользователя, передаваемые при добровольной авторизации через Telegram OpenID Connect.
          </li>
          <li>
            <strong>Технические данные:</strong> cookie сессии (<code className="md-code">HttpOnly</code>),
            сведения о времени обращения и журналы безопасности для защиты от злоупотреблений.
          </li>
        </ul>
      </section>

      <section className="lp-legal-section">
        <h2>3. Цели обработки и отсутствие рекламы</h2>
        <p>
          Персональные данные обрабатываются исключительно для работы учебного процесса: сохранения
          черновиков и результатов, проверки работ преподавателем, построения учебного плана и
          карты владения темами, а также отправки сервисных уведомлений (подтверждение почты, сброс
          пароля, уведомления о заданиях и проверке).
        </p>
        <p>
          Платформа не размещает рекламу, не использует рекламные трекеры и не продаёт персональные
          данные третьим лицам.
        </p>
      </section>

      <section className="lp-legal-section">
        <h2>4. Сервисы доставки и безопасность хранения</h2>
        <ul>
          <li>
            <strong>Электронная почта:</strong> для отправки писем подтверждения почты, сброса
            пароля и учебных уведомлений используется настроенный почтовый SMTP-сервис
            {supportEmail ? (
              <>
                {' '}
                (отправитель <span translate="no">{supportEmail}</span>)
              </>
            ) : null}
            . Почтовые уведомления можно отключить в любое время в разделе{' '}
            <code className="md-code">/profile</code>.
          </li>
          <li>
            <strong>Telegram:</strong> при добровольном подключении Telegram используются
            официальный механизм входа Telegram OpenID Connect и бот уведомлений. Привязку можно
            отменить в <code className="md-code">/profile</code>.
          </li>
          <li>
            <strong>Защита данных:</strong> пароли хранятся только в виде криптографических хэшей
            (Argon2id/scrypt), загружаемые фотографии перед отправкой очищаются от EXIF и GPS
            метаданных, а преподаватели видят данные только закреплённых за ними учеников.
          </li>
        </ul>
      </section>

      <section className="lp-legal-section">
        <h2>5. Права пользователя и удаление данных</h2>
        <p>
          Пользователь вправе в любой момент обновить сведения профиля, сменить электронную почту,
          отозвать согласие на уведомления или запросить полное удаление учётной записи вместе со
          всеми сдачами, заметками и загруженными файлами.
        </p>
        <p>
          Удаление выполняется преподавателем или администратором в кабинете платформы
          {supportEmail ? (
            <>
              {' '}
              либо по обращению на адрес{' '}
              <a href={`mailto:${supportEmail}`} translate="no">
                {supportEmail}
              </a>
            </>
          ) : null}
          . Срок обработки запроса на удаление — не более 10 рабочих дней.
        </p>
      </section>
    </LegalShell>
  );
}

export function TermsOfUsePage() {
  const landingHost = getDisplayLandingHost();
  const appHost = getConfiguredAppHost();
  const supportEmail = getConfiguredSupportEmail();
  const isLocalHost = isLocalHostname(landingHost.split(':')[0] || '');
  const hostsLabel = buildPublicHostsLabel(landingHost, appHost);

  return (
    <LegalShell
      title="Условия использования"
      kicker="Правила работы с платформой"
      updatedAt="2026 года"
    >
      <section className="lp-legal-section">
        <h2>1. Назначение сервиса</h2>
        <p>
          Платформа «Математика»{hostsLabel ? <> ({hostsLabel})</> : null} предназначена для
          индивидуальных и групповых занятий математикой: изучения конспектов с формулами,
          выполнения домашних заданий, загрузки фотографий тетрадей, проверки решений преподавателем
          и планирования повторений.
        </p>
      </section>

      <section className="lp-legal-section">
        <h2>2. Учётная запись и доступ</h2>
        <ul>
          <li>
            Ученики могут зарегистрироваться самостоятельно на странице{' '}
            <code className="md-code">/register</code> или по приглашению преподавателя.
          </li>
          <li>
            Доступ преподавателей и администраторов предоставляется по приглашению или
            администратором платформы.
          </li>
          <li>
            Пользователь обязуется бережно хранить пароль и персональные MCP-ключи, не передавать их
            третьим лицам и сообщать о подозрении на несанкционированный доступ.
          </li>
        </ul>
      </section>

      <section className="lp-legal-section">
        <h2>3. Учебные материалы и загружаемые файлы</h2>
        <ul>
          <li>
            Пользователь сохраняет права на загружаемые фотографии решений, PDF-файлы и личные
            заметки и предоставляет платформе техническое право хранить и показывать их самому
            пользователю и его преподавателю в рамках учебного процесса.
          </li>
          <li>
            Для загрузки допускаются изображения JPEG, PNG, WebP и документы PDF размером до 10 МБ
            (до 5 файлов на вопрос и до 20 файлов на работу).
          </li>
          <li>
            Запрещается загружать вредоносные файлы, нарушать законодательство Российской Федерации,
            пытаться получить доступ к данным других пользователей или создавать искусственную
            нагрузку на сервер.
          </li>
        </ul>
      </section>

      <section className="lp-legal-section">
        <h2>4. Работа сервиса и ограничения</h2>
        <p>
          Платформа предоставляется «как есть» для образовательных целей. Мы выполняем регулярное
          резервное копирование базы данных и стремимся обеспечивать стабильную работу сервиса, но
          можем проводить технические обновления с кратковременным перерывом доступности.
        </p>
      </section>

      <section className="lp-legal-section">
        <h2>5. Контакты и обновление условий</h2>
        <p>
          Условия использования могут обновляться при развитии функциональности платформы. Актуальная
          версия всегда доступна по адресу{' '}
          <span translate="no">{isLocalHost ? '/terms' : `${landingHost}/terms`}</span>.
          {supportEmail ? (
            <>
              {' '}
              По вопросам работы сервиса и удаления учётных записей можно написать на{' '}
              <a href={`mailto:${supportEmail}`} translate="no">
                {supportEmail}
              </a>
              .
            </>
          ) : (
            ' По вопросам работы сервиса и удаления учётных записей обращайтесь к администратору платформы.'
          )}
        </p>
      </section>
    </LegalShell>
  );
}
