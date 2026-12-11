/**
 * Google Apps Script — GitHub Actions "Deploy to GitHub Pages" iş akışını güvenilir şekilde tetikler.
 * (GitHub'ın kendi cron'u slotları düşürebiliyor; bu script Google sunucularında çalışır,
 *  bilgisayarın açık olması gerekmez.)
 *
 * KURULUM
 * 1) GitHub → Settings → Developer settings → Fine-grained tokens → yeni token:
 *    Repository: mvelinamli.github.io, İzin: "Actions: Read and write".
 * 2) script.google.com → Yeni proje → bu dosyanın içeriğini yapıştır.
 *    Project Settings → Time zone = Europe/Istanbul;
 *    Script Properties → GITHUB_PAT = <token>
 * 3) Önce `tetikleDeploy`'u bir kez çalıştır (test), sonra `kurZamanlayici`'yı bir kez çalıştır.
 */
const GITHUB_OWNER = 'mvelinamli';
const GITHUB_REPO = 'mvelinamli.github.io';
const WORKFLOW_FILE = 'deploy.yml';
const BRANCH = 'main';
const SAATLER = [8, 10, 12, 15, 19]; // TSİ

function tetikleDeploy() {
  const token = PropertiesService.getScriptProperties().getProperty('GITHUB_PAT');
  if (!token) throw new Error('GITHUB_PAT Script Property tanımlı değil.');
  const url = 'https://api.github.com/repos/' + GITHUB_OWNER + '/' + GITHUB_REPO +
    '/actions/workflows/' + WORKFLOW_FILE + '/dispatches';
  const res = UrlFetchApp.fetch(url, {
    method: 'post',
    contentType: 'application/json',
    headers: {
      Authorization: 'Bearer ' + token,
      Accept: 'application/vnd.github+json',
      'X-GitHub-Api-Version': '2022-11-28',
    },
    payload: JSON.stringify({ ref: BRANCH }),
    muteHttpExceptions: true,
  });
  const code = res.getResponseCode();
  if (code !== 204) {
    throw new Error('GitHub dispatch başarısız: HTTP ' + code + ' ' + res.getContentText());
  }
  console.log('Deploy tetiklendi (HTTP 204).');
}

function kurZamanlayici() {
  ScriptApp.getProjectTriggers().forEach(function (t) {
    if (t.getHandlerFunction() === 'tetikleDeploy') ScriptApp.deleteTrigger(t);
  });
  SAATLER.forEach(function (h) {
    ScriptApp.newTrigger('tetikleDeploy').timeBased().everyDays(1).atHour(h).nearMinute(30).create();
  });
  console.log('Tetikleyiciler kuruldu: ' + SAATLER.join(', ') + ' (~:30)');
}
