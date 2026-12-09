// Налаштування анкети (№5 + №6). Заповнити перед запуском збору.
window.KYIV_SURVEY_CONFIG = {
  // URL веб-застосунку Google Apps Script (див. apps_script/README.md), вигляду
  // https://script.google.com/macros/s/…/exec
  // Порожньо — тестовий режим: відповіді лишаються в браузері (localStorage) і нікуди не надсилаються.
  endpoint: 'https://script.google.com/macros/s/AKfycbzgvFtyd_RbOii2Hp08ijZEWOwUE0fZh_8aVp5eL4mC0Euglxd7hHkIMdYOh2-ioXgW/exec',

  // Тексти для згоди й розкриття. [УЗГОДИТИ] — №6 (test_protocol.md, розділи 3–4).
  team_contact: '[e-mail команди]',
  teacher: '[ім\'я викладача]',
  support_html: '[УЗГОДИТИ: перевірені контакти психологічної підтримки]',

  questionnaire_version: 'q0.8',
};
