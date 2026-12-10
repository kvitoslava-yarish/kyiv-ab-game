// Налаштування анкети (№5 + №6). Заповнити перед запуском збору.
window.KYIV_SURVEY_CONFIG = {
  // URL веб-застосунку Google Apps Script (див. apps_script/README.md), вигляду
  // https://script.google.com/macros/s/…/exec
  // Порожньо — тестовий режим: відповіді лишаються в браузері (localStorage) і нікуди не надсилаються.
  endpoint: 'https://script.google.com/macros/s/AKfycbzgvFtyd_RbOii2Hp08ijZEWOwUE0fZh_8aVp5eL4mC0Euglxd7hHkIMdYOh2-ioXgW/exec',

  // Тексти для згоди й розкриття (№6: questionnaire.md v0.9, розділ 5; test_protocol.md, розділ 3).
  team_contact: 'illia.chaikovskyi.25@kse.org.ua',
  teacher: 'Тимофій Бірк',
  authors: 'Владислав Рак, Ілля Чайковський, Квітослава-Ольга Яріш, Кароліна Бурій, Марія Верескун, Марія Підгорна',
  // Контакти підтримки перевірено 10.12.2026; перед запуском зробити тестовий дзвінок на кожен номер.
  support_html: `<ul class="help">
      <li><a href="tel:0800210160"><b>0 800 210 160</b></a> — лінія «Людина в біді» (цілодобово)</li>
      <li><a href="tel:116111"><b>116 111</b></a> або <a href="tel:0800500225"><b>0 800 500 225</b></a> — лінія довіри для молоді до 25 років «Ла Страда-Україна» (цілодобово, анонімно)</li>
      <li><a href="tel:0800331200"><b>0 800 331 200</b></a> або чат у Telegram — UA Mental Help (щодня 10:00–21:00); застосунок «Я тут» із вправами, щоб заспокоїтися, — цілодобово: <a href="https://uamentalhelp.org/get-help" target="_blank" rel="noopener">uamentalhelp.org/get-help</a></li>
    </ul>
    <p>Якщо є загроза життю — <a href="tel:112"><b>112</b></a>.</p>`,

  questionnaire_version: 'q0.9',
};
