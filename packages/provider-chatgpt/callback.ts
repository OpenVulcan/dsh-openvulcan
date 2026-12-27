import { randomBytes } from 'node:crypto'
import type { ServerResponse } from 'node:http'
import { vulcanSymbol } from '../core/brand.ts'

const copy = {
  en: ['Authorization complete', 'ChatGPT is connected. Return to DeepSeek Harness to continue.', 'Authorization failed', 'Return to DeepSeek Harness and start sign-in again.', 'Close this tab', 'You can close this tab manually.'],
  zh: ['授权成功', 'ChatGPT 已连接，请返回 DeepSeek Harness 继续使用。', '授权未完成', '请返回 DeepSeek Harness，重新发起登录。', '关闭此标签页', '请手动关闭此标签页。'],
  ja: ['認証が完了しました', 'ChatGPT に接続しました。DeepSeek Harness に戻ってください。', '認証に失敗しました', 'DeepSeek Harness に戻り、もう一度ログインしてください。', 'タブを閉じる', 'このタブを手動で閉じてください。'],
  de: ['Anmeldung erfolgreich', 'ChatGPT ist verbunden. Kehre zu DeepSeek Harness zurück.', 'Anmeldung fehlgeschlagen', 'Starte die Anmeldung in DeepSeek Harness erneut.', 'Tab schließen', 'Du kannst diesen Tab manuell schließen.'],
  es: ['Autorización completada', 'ChatGPT se ha conectado. Vuelve a DeepSeek Harness para continuar.', 'Error de autorización', 'Vuelve a DeepSeek Harness e inicia sesión de nuevo.', 'Cerrar pestaña', 'Puedes cerrar esta pestaña manualmente.'],
  fr: ['Autorisation réussie', 'ChatGPT est connecté. Revenez à DeepSeek Harness pour continuer.', 'Échec de l’autorisation', 'Revenez à DeepSeek Harness et reconnectez-vous.', 'Fermer cet onglet', 'Vous pouvez fermer cet onglet manuellement.'],
  pt: ['Autorização concluída', 'ChatGPT conectado. Volte ao DeepSeek Harness para continuar.', 'Falha na autorização', 'Volte ao DeepSeek Harness e entre novamente.', 'Fechar esta aba', 'Você pode fechar esta aba manualmente.'],
  ru: ['Вход выполнен', 'ChatGPT подключён. Вернитесь в DeepSeek Harness, чтобы продолжить.', 'Ошибка авторизации', 'Вернитесь в DeepSeek Harness и войдите снова.', 'Закрыть вкладку', 'Можно закрыть эту вкладку вручную.'],
} as const

// Use only trusted copy. The callback URL, grant and provider errors never enter the document.
// 页面只使用固定译文，回调参数、凭据和供应商错误均不写入文档。
export function respond(res: ServerResponse, status: 200 | 400, language?: string) {
  const code = language?.split(/[-_,;]/, 1)[0]?.toLowerCase()
  const lang = code && Object.hasOwn(copy, code) ? code as keyof typeof copy : 'en'
  const [success, connected, failure, retry, close, hint] = copy[lang]
  const title = status === 200 ? success : failure
  const nonce = randomBytes(18).toString('base64')
  res.writeHead(status, {
    'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store',
    'Referrer-Policy': 'no-referrer', 'X-Content-Type-Options': 'nosniff', Connection: 'close',
    'Content-Security-Policy': `default-src 'none'; base-uri 'none'; frame-ancestors 'none'; form-action 'none'; img-src data:; style-src 'nonce-${nonce}'; script-src 'nonce-${nonce}'`,
  })
  const mark = vulcanSymbol('#fafbfc', 78, 87)
  const lines = Array.from({ length: 44 }, (_, i) =>
    `<path d="M-10 ${88 + 6*i} C350 ${-44 + 8*i} 492 ${325 + i} 844 ${196 + 4*i} S1290 ${18 + 7*i} 1450 ${122 + 2*i}"/>`).join('')
  res.end(`<!doctype html><html lang="${lang}"><head><meta charset="utf-8">
<script nonce="${nonce}">history.replaceState(null,"",location.pathname)</script>
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>${title} · OpenVulcan</title><link rel="icon" href="data:image/svg+xml,${encodeURIComponent(mark)}">
<style nonce="${nonce}">
*{box-sizing:border-box}body{margin:0;background:#0b0d11;color:#f6f7fb;font:16px/1.6 system-ui,"Microsoft YaHei",sans-serif}
main{position:relative;isolation:isolate;min-height:100vh;min-height:100svh;display:grid;place-items:center;padding:64px 22px;overflow:hidden;
background:radial-gradient(ellipse 50% 46% at 50% 90%,#ff581412,transparent),radial-gradient(ellipse at top,#1b1e24,transparent 74%)}
main:before{content:"";position:absolute;inset:0;z-index:-2;background:linear-gradient(#ffffff06 1px,transparent 1px),linear-gradient(90deg,#ffffff06 1px,transparent 1px);background-size:56px 56px;mask-image:linear-gradient(black,transparent 72%)}
.waves{position:absolute;bottom:-5%;width:100%;min-width:960px;height:42%;z-index:-1}
section{text-align:center;max-width:640px}header{display:flex;flex-direction:column;align-items:center;gap:16px}
header svg{filter:drop-shadow(8px -8px 30px #ff5b233f)}strong{font-size:23px;letter-spacing:-.8px;font-weight:620}
strong span{color:#ff6429}h1{font-size:clamp(32px,4.6vw,52px);line-height:1.22;letter-spacing:-.025em;text-wrap:balance;margin:40px 0 12px}p{color:#b1b7c1;margin:0;text-wrap:balance}
button{font:inherit;font-size:14px;font-weight:600;margin:32px 0 12px;padding:11px 32px;border:1px solid #545961;background:#1c2027;color:#fff;cursor:pointer}
button:hover,button:focus-visible{border-color:#ff6429;background:#292e36}aside{height:24px;color:#c6c9d0;font-size:13px}
</style></head><body><main>
<svg class="waves" viewBox="0 0 1440 360" preserveAspectRatio="none" aria-hidden="true" fill="none" stroke="url(#ember)" stroke-width=".8">
<defs><linearGradient id="ember" x2="0" y2="1"><stop stop-color="#ff6429" stop-opacity=".62"/><stop offset="1" stop-color="#ff4b10" stop-opacity=".02"/></linearGradient></defs>${lines}</svg>
<section><header>${mark}<strong>Open<span>Vulcan</span></strong></header>
<h1>${title}</h1><p>${status === 200 ? connected : retry}</p><button type="button">${close}</button><aside role="status"></aside></section>
</main><script nonce="${nonce}">document.querySelector("button").onclick=()=>{window.close();document.querySelector("aside").textContent=${JSON.stringify(hint)}}</script></body></html>`)
}
