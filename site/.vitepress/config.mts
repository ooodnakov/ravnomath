import { defineConfig } from 'vitepress'

export default defineConfig({
  base: '/ravnomath/',
  cleanUrls: true,
  lang: 'ru-RU',
  title: 'RavnoMath',
  description:
    'Self-hosted платформа для занятий и домашних работ по математике: Markdown + KaTeX, алгебраическая автопроверка, фото тетради, OCR, FSRS и MCP.',

  head: [
    ['link', { rel: 'icon', href: '/ravnomath/logo.svg', type: 'image/svg+xml' }],
    ['link', { rel: 'preconnect', href: 'https://fonts.googleapis.com' }],
    ['link', { rel: 'preconnect', href: 'https://fonts.gstatic.com', crossorigin: '' }],
    [
      'link',
      {
        rel: 'stylesheet',
        href: 'https://fonts.googleapis.com/css2?family=Golos+Text:wght@400;500;600&family=JetBrains+Mono:wght@400;500;600&family=Literata:opsz,wght@7..72,600;7..72,700&display=swap',
      },
    ],
    [
      'script',
      { id: 'check-color-theme' },
      "(()=>{try{const t=localStorage.getItem('ooodnakov-docs-theme');if(t&&/^(solarized|gruvbox|catppuccin|nord|tokyo-night|dracula|rose-pine)$/.test(t))document.documentElement.setAttribute('data-theme',t)}catch{}})()",
    ],
  ],

  themeConfig: {
    logo: '/logo.svg',
    siteTitle: 'RavnoMath',

    search: {
      provider: 'local',
      options: {
        translations: {
          button: {
            buttonText: 'Поиск',
            buttonAriaLabel: 'Поиск по документации',
          },
          modal: {
            displayDetails: 'Показать подробности',
            resetButtonTitle: 'Сбросить запрос',
            backButtonTitle: 'Закрыть поиск',
            noResultsText: 'Ничего не найдено по запросу',
            footer: {
              selectText: 'выбрать',
              selectKeyAriaLabel: 'выбрать',
              navigateText: 'перейти',
              navigateUpKeyAriaLabel: 'вверх',
              navigateDownKeyAriaLabel: 'вниз',
              closeText: 'закрыть',
              closeKeyAriaLabel: 'закрыть',
            },
          },
        },
      },
    },

    socialLinks: [
      { icon: 'github', link: 'https://github.com/ooodnakov/ravnomath' },
    ],

    nav: [
      { text: 'Обзор', link: '/guide/overview' },
      { text: 'Уроки и задания', link: '/content/lessons' },
      { text: 'Интеграции', link: '/integrations/mcp' },
      { text: 'Эксплуатация', link: '/operations/deployment' },
      { text: 'ravnomath.ru', link: 'https://ravnomath.ru' },
    ],

    sidebar: [
      {
        text: 'Начало работы',
        items: [
          { text: 'Обзор и возможности', link: '/guide/overview' },
          { text: 'Локальный запуск', link: '/guide/quick-start' },
        ],
      },
      {
        text: 'Уроки и задания',
        items: [
          { text: 'Уроки в Markdown и KaTeX', link: '/content/lessons' },
          { text: 'Задания, автопроверка и CLI', link: '/content/homework-json' },
        ],
      },
      {
        text: 'Интеграции',
        items: [
          { text: 'MCP-сервер и плагин', link: '/integrations/mcp' },
          { text: 'Локальный GPU OCR-воркер', link: '/integrations/ocr-worker' },
        ],
      },
      {
        text: 'Эксплуатация и архитектура',
        items: [
          { text: 'Деплой и скрипты', link: '/operations/deployment' },
          { text: 'Переменные окружения', link: '/operations/environment' },
          { text: 'Архитектура и безопасность', link: '/reference/architecture' },
        ],
      },
    ],

    editLink: {
      pattern: 'https://github.com/ooodnakov/ravnomath/edit/main/site/:path',
      text: 'Редактировать страницу на GitHub',
    },

    docFooter: {
      prev: 'Предыдущая страница',
      next: 'Следующая страница',
    },
    outline: {
      label: 'На этой странице',
    },
    returnToTopLabel: 'Наверх',
    sidebarMenuLabel: 'Меню',
    darkModeSwitchLabel: 'Оформление',
    lightModeSwitchTitle: 'Переключить на светлую тему',
    darkModeSwitchTitle: 'Переключить на тёмную тему',

    footer: {
      message: 'Документация RavnoMath · Bun + Hono + React + PostgreSQL',
      copyright: '© Aleksandr Odnakov (@ooodnakov)',
    },
  },
})
