import { useEffect, useMemo, useState } from 'react';
import type { MouseEvent, ReactNode } from 'react';
import {
  ArrowRight,
  BarChart3,
  BookOpen,
  CalendarCheck2,
  Check,
  CheckCircle2,
  ClipboardList,
  Menu,
  X,
} from 'lucide-react';
import { MathText } from '../math/MathText';
import { isPlainLeftClick, navigate } from '../navigation';
import {
  buildAppHref,
  getConfiguredAppHost,
  getConfiguredAppOrigin,
  getDisplayLandingHost,
  isExternalAppNavigation,
  isLocalHostname,
} from '../platform/hosts';
import { encodeQrSvg } from '../platform/qr';
import { HeroNotebookPreview } from './HeroNotebookPreview';
import { PhotoReviewPreview } from './PhotoReviewPreview';
import './landing.css';

const MASTERY_TOPICS = [
  {
    name: 'Обыкновенные дроби',
    percent: 92,
    status: 'Уверенно',
    accuracy: 89,
    review: 'повторение 18 декабря',
    due: false,
  },
  {
    name: 'Линейные уравнения',
    percent: 84,
    status: 'Уверенно',
    accuracy: 81,
    review: 'повторение 21 декабря',
    due: false,
  },
  {
    name: 'Квадратные корни',
    percent: 58,
    status: 'Пора повторить',
    accuracy: 54,
    review: 'повторение сегодня',
    due: true,
  },
  {
    name: 'Планиметрия',
    percent: 74,
    status: 'В работе',
    accuracy: 70,
    review: 'повторение 16 декабря',
    due: false,
  },
] as const;

function AppLink({
  path,
  className,
  children,
  onAfterClick,
}: {
  path: string;
  className: string;
  children: ReactNode;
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

function LocalLink({
  to,
  className,
  children,
  onAfterClick,
}: {
  to: string;
  className: string;
  children: ReactNode;
  onAfterClick?: () => void;
}) {
  function handleClick(event: MouseEvent<HTMLAnchorElement>) {
    onAfterClick?.();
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

export function LandingPage() {
  const [menuOpen, setMenuOpen] = useState(false);
  const appHost = getConfiguredAppHost();
  const landingHost = getDisplayLandingHost();
  const isLocalHost =
    isLocalHostname(appHost.split(':')[0] || '') ||
    isLocalHostname(landingHost.split(':')[0] || '');
  const appOrigin =
    getConfiguredAppOrigin() ||
    (typeof window !== 'undefined' && /^https?:\/\//i.test(window.location?.origin || '')
      ? window.location.origin
      : `https://${appHost}`);
  const qrData = useMemo(() => encodeQrSvg(`${appOrigin}/upload/demo`, 3), [appOrigin]);

  useEffect(() => {
    document.title = 'RavnoMath — математика с преподавателем: задачи, уроки и проверка тетрадей';
    return () => {
      document.title = 'RavnoMath';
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

  useEffect(() => {
    if (!menuOpen || typeof window === 'undefined' || typeof window.matchMedia !== 'function') {
      return;
    }
    const desktopQuery = window.matchMedia('(min-width: 861px)');
    if (desktopQuery.matches) {
      setMenuOpen(false);
      return;
    }
    const onViewportChange = (event: MediaQueryListEvent) => {
      if (event.matches) setMenuOpen(false);
    };
    desktopQuery.addEventListener('change', onViewportChange);
    return () => desktopQuery.removeEventListener('change', onViewportChange);
  }, [menuOpen]);

  return (
    <div className="lp-shell">
      <a className="skip-link" href="#lp-main">
        Перейти к содержанию
      </a>

      <header className="lp-header">
        <div className="lp-wrap">
          <div className="lp-header__inner">
            <a className="wordmark" href="#lp-top" aria-label="RavnoMath — наверх">
              <span className="wordmark__mark" aria-hidden="true" />
              <span>RavnoMath</span>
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
            </nav>

            <div className="lp-header__actions">
              <AppLink path="/login" className="btn btn--quiet lp-header__login lp-btn-step">
                Войти
              </AppLink>
              <LocalLink to="/try" className="btn lp-header__cta lp-btn-step">
                Попробовать урок
              </LocalLink>
              <button
                type="button"
                className="lp-menu-toggle"
                aria-expanded={menuOpen}
                aria-controls="lp-mobile-menu"
                aria-label={menuOpen ? 'Закрыть меню' : 'Открыть меню'}
                onClick={() => setMenuOpen((prev) => !prev)}
              >
                {menuOpen ? (
                  <X size={20} aria-hidden="true" />
                ) : (
                  <Menu size={20} aria-hidden="true" />
                )}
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
                <LocalLink
                  to="/try"
                  className="lp-mobile-drawer__link"
                  onAfterClick={() => setMenuOpen(false)}
                >
                  Попробовать урок
                </LocalLink>
              </nav>
              <div className="lp-mobile-drawer__actions">
                <LocalLink
                  to="/try"
                  className="btn btn--block"
                  onAfterClick={() => setMenuOpen(false)}
                >
                  Попробовать урок
                </LocalLink>
                <AppLink
                  path="/"
                  className="btn btn--secondary btn--block"
                  onAfterClick={() => setMenuOpen(false)}
                >
                  Открыть платформу
                </AppLink>
                <AppLink
                  path="/login"
                  className="btn btn--quiet btn--block"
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
                <h1 id="lp-hero-title" className="lp-hero__title">
                  RavnoMath — математика с преподавателем, без файлов и переписок
                </h1>

                <p className="lp-hero__lead">
                  Ученик решает задачу, загружает фото тетради, а преподаватель оставляет обратную связь
                  прямо на снимке и подсказывает, что повторить.
                </p>

                <div className="lp-hero__actions">
                  <div className="lp-hero__student-actions" role="group" aria-label="Действия ученика">
                    <LocalLink to="/try" className="btn lp-btn-step">
                      Попробовать урок
                      <ArrowRight size={17} aria-hidden="true" />
                    </LocalLink>
                    <AppLink path="/" className="btn btn--secondary lp-btn-step">
                      Открыть задания
                    </AppLink>
                  </div>
                  <div
                    className="lp-hero__teacher-path"
                    role="group"
                    aria-labelledby="lp-hero-teacher-label"
                  >
                    <span id="lp-hero-teacher-label" className="lp-hero__teacher-label">
                      Для преподавателя
                    </span>
                    <AppLink path="/teacher" className="lp-hero__teacher">
                      Открыть кабинет преподавателя
                    </AppLink>
                  </div>
                </div>

                <div className="lp-hero__facts">
                  <span className="lp-hero__fact">
                    <Check size={15} aria-hidden="true" />
                    Уроки и задания открыты всем — без регистрации
                  </span>
                  <span className="lp-hero__fact">
                    <Check size={15} aria-hidden="true" />
                    Личный план и проверка — по приглашению преподавателя
                  </span>
                </div>
              </div>

              <div className="lp-hero__visual">
                <HeroNotebookPreview />
              </div>
            </div>
          </div>
        </section>

        {/* Screen 2: Student Study Workbench & QR Upload */}
        <section
          id="student-desk"
          className="lp-section lp-section--surface"
          aria-labelledby="lp-desk-title"
        >
          <div className="lp-wrap">
            <div className="lp-section__head">
              <h2 id="lp-desk-title" className="lp-section__title">
                Решение и фото тетради — в одном рабочем окне
              </h2>
              <p className="lp-section__lead">
                Ученик открывает урок, решает задачи и загружает фото с компьютера или телефона. Черновики,
                заметки и материалы остаются рядом с заданием.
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
                      Уроки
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
                      <span>Урок рядом</span>
                      <span className="lp-pill-status lp-pill-status--success">Изучено</span>
                    </div>
                    <h3 className="lp-wb-pane__title">Свойства квадратного корня</h3>
                    <div className="lp-callout">
                      <span className="lp-callout__label">Правило</span>
                      <span>
                        Для{' '}
                        <mark className="lp-note-hl">
                          <MathText text="неотрицательных $a \ge 0$ и $b \ge 0$" />
                        </mark>{' '}
                        <MathText text="выполняется $\sqrt{a \cdot b} = \sqrt{a} \cdot \sqrt{b}$." />
                      </span>
                    </div>
                    <div className="lp-note-pin">
                      <span className="lp-note-pin__num" aria-hidden="true">
                        1
                      </span>
                      <span className="lp-note-pin__text">
                        Личная заметка: сначала проверять знак подкоренного выражения.
                      </span>
                    </div>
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

              <ul className="lp-steps-list">
                <li className="lp-step-row">
                  <h3 className="lp-step-row__title">Автосохранение черновиков и самооценка</h3>
                  <p className="lp-step-row__text">
                    Ответы, открытые подсказки и отметка «самостоятельно», «с подсказкой» или «не
                    получилось» сохраняются на сервере. Вопрос можно пропустить без блокировки сдачи.
                  </p>
                </li>
                <li className="lp-step-row">
                  <h3 className="lp-step-row__title">Две панели и личные заметки в уроках</h3>
                  <p className="lp-step-row__text">
                    Держите урок с формулами слева, а бланк домашнего задания справа.
                    Выделяйте фрагменты текста и прикрепляйте к ним личные заметки — все они
                    сохраняются в профиле.
                  </p>
                </li>
                <li className="lp-step-row">
                  <h3 className="lp-step-row__title">Фото тетради с компьютера или по QR-коду</h3>
                  <p className="lp-step-row__text">
                    Для развёрнутых задач поддерживаются JPEG, PNG, WebP и PDF до 10 МБ. Файлы
                    можно прикрепить прямо в браузере или снять с телефона по одноразовому QR.
                  </p>
                </li>
              </ul>
            </div>
          </div>
        </section>

        {/* Screen 3: Interactive Teacher Photo Review Workbench */}
        <section
          id="photo-review"
          className="lp-section lp-section--paper"
          aria-labelledby="lp-review-title"
        >
          <div className="lp-wrap">
            <div className="lp-section__head">
              <h2 id="lp-review-title" className="lp-section__title">
                Преподаватель оставляет обратную связь прямо на фото
              </h2>
              <p className="lp-section__lead">
                После загрузки преподаватель отмечает ошибку точкой или рамкой поверх фотографии тетради,
                пишет формульный комментарий и при необходимости возвращает работу на доработку. Нажмите
                на маркеры 1 и 2, чтобы посмотреть связь с комментариями.
              </p>
            </div>

            <PhotoReviewPreview />
          </div>
        </section>

        {/* Screen 4: FSRS Mastery, Curriculum/Bank, Markdown + MCP */}
        <section
          id="mastery-tools"
          className="lp-section lp-section--surface"
          aria-labelledby="lp-tools-title"
        >
          <div className="lp-wrap">
            <div className="lp-section__head">
              <h2 id="lp-tools-title" className="lp-section__title">
                После проверки — понятный план повторения
              </h2>
              <p className="lp-section__lead">
                После проверки видно, какие темы уже закрепились и что стоит повторить. Преподаватель может
                собрать план из уроков, заданий и рубежных проверок.
              </p>
            </div>

            <div className="lp-grid-3">
              <article className="lp-card">
                <div className="lp-card__head">
                  <h3 className="lp-card__title">Карта владения темами</h3>
                  <p className="lp-card__text">
                    Для каждой темы видно, насколько уверенно она закреплена, когда её стоит
                    повторить и где остались пробелы — у ученика и у преподавателя.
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
                      <span className="lp-mastery-row__meta num">
                        Точность {topic.accuracy}% · {topic.review}
                      </span>
                    </div>
                  ))}
                </div>
                <p className="lp-mastery-note">
                  Процент — уровень освоения по проверенным работам, а не школьная оценка.
                </p>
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

              <article className="lp-card lp-card--secondary">
                <div className="lp-card__head">
                  <h3 className="lp-card__title">Материалы и интеграции</h3>
                  <p className="lp-card__text">
                    Дополнительный слой для занятий: уроки с правилами и примерами, личные заметки. В
                    профиле выпускаются персональные MCP-ключи для AI-ассистентов.
                  </p>
                </div>

                <div className="lp-md-preview">
                  <div className="lp-md-lesson">
                    <span className="lp-md-lesson__tag">Урок · Квадратные уравнения</span>
                    <span className="lp-md-lesson__title">Дискриминант и корни</span>
                  </div>
                  <div className="lp-callout">
                    <span className="lp-callout__label">Правило</span>
                    <MathText text="Дискриминант квадратного уравнения: $$D = b^2 - 4ac$$" />
                  </div>
                  <div className="lp-mcp-meta">
                    <span>Ключи в /profile</span>
                    <code className="lp-mcp-host">
                      {isLocalHost ? '/api/mcp' : `${appHost}/api/mcp`}
                    </code>
                  </div>
                </div>
              </article>
            </div>

            <p className="lp-tech-note">
              Техническая основа: FSRS для интервального повторения, KaTeX для формул, Markdown для уроков
              и MCP для AI-ассистентов.
            </p>
          </div>
        </section>

        {/* Screen 5: Start paths + Closing band */}
        <section
          id="start-paths"
          className="lp-section lp-section--paper"
          aria-labelledby="lp-start-title"
        >
          <div className="lp-wrap">
            <div className="lp-section__head">
              <h2 id="lp-start-title" className="lp-section__title">
                Начать ученику или преподавателю
              </h2>
              <p className="lp-section__lead">
                Выберите свой путь: ученик может сразу открыть урок или задания, а преподаватель — перейти
                в отдельный кабинет для работы с курсами и проверкой.
              </p>
            </div>

            <div className="lp-paths-grid">
              <article className="lp-path-card">
                <div>
                  <h3 className="lp-path-card__title">Ученику</h3>
                  <p className="lp-path-card__text">
                    Откройте тренажёр и уроки прямо сейчас или войдите через Telegram или
                    электронную почту, чтобы видеть личный план, сохранять заметки в уроках,
                    загружать фото тетради и разбирать пометки преподавателя.
                  </p>
                </div>
                <div className="lp-path-card__actions">
                  <AppLink path="/" className="btn lp-btn-step">
                    Открыть задания
                  </AppLink>
                  <AppLink path="/notes" className="btn btn--secondary lp-btn-step">
                    Читать уроки
                  </AppLink>
                </div>
              </article>

              <article className="lp-path-card lp-path-card--teacher">
                <div>
                  <h3 className="lp-path-card__title">Преподавателю</h3>
                  <p className="lp-path-card__text">
                    Управляйте курсами и банком задач, собирайте и назначайте работы с ограничением
                    попыток, проверяйте рукописные решения в сплит-режиме и приглашайте учеников по
                    ссылке.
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
                  {isLocalHost
                    ? 'Рабочее пространство открыто для занятий'
                    : `Рабочее пространство открыто на ${appHost}`}
                </h2>
                <p className="lp-close-sheet__text">
                  Переходите к задачам, урокам с формулами или войдите через Telegram и электронную
                  почту.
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
                <span>RavnoMath</span>
              </a>
              <span className="lp-footer__note">
                {isLocalHost
                  ? 'Учебная платформа по математике · 5–11 класс'
                  : `${landingHost} · учебная платформа`}
              </span>
            </div>

            <nav className="lp-footer__links" aria-label="Ссылки платформы">
              <LocalLink to="/try" className="lp-footer__link">
                Попробовать урок
              </LocalLink>
              <AppLink path="/" className="lp-footer__link">
                Платформа
              </AppLink>
              <AppLink path="/notes" className="lp-footer__link">
                Уроки
              </AppLink>
              <AppLink path="/login" className="lp-footer__link">
                Вход
              </AppLink>
              <AppLink path="/teacher" className="lp-footer__link">
                Преподавателю
              </AppLink>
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
