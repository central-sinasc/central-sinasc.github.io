// Central de Obras Sinasc - janela do Windows.
const { app, BrowserWindow, protocol, net, shell, session } = require('electron');
const path = require('path');
const { pathToFileURL } = require('url');

const PASTA = path.join(__dirname, 'app');
const INICIO = 'central://app/index.html';
protocol.registerSchemesAsPrivileged([{ scheme: 'central', privileges: { standard: true, secure: true, supportFetchAPI: true } }]);
app.setAppUserModelId('br.com.sinasc.centraldeobras');

let janela;
if (!app.requestSingleInstanceLock()) app.quit();
app.on('second-instance', () => { if (janela) { if (janela.isMinimized()) janela.restore(); janela.focus(); } });

app.whenReady().then(() => {
  protocol.handle('central', pedido => {
    const alvo = path.normalize(path.join(PASTA, decodeURIComponent(new URL(pedido.url).pathname)));
    if (!alvo.startsWith(PASTA + path.sep)) return new Response('', { status: 404 });
    return net.fetch(pathToFileURL(alvo).toString());
  });
  session.defaultSession.setPermissionRequestHandler((_, __, responder) => responder(false));
  session.defaultSession.setPermissionCheckHandler(() => false);
  // O fundo de mapa exige que o programa se identifique (o painel isolado nao envia a origem).
  session.defaultSession.webRequest.onBeforeSendHeaders({ urls: ['https://*.openstreetmap.org/*'] }, (d, seguir) =>
    seguir({ requestHeaders: { ...d.requestHeaders, 'User-Agent': 'CentralDeObras/' + app.getVersion() } }));
  session.defaultSession.setUserAgent(session.defaultSession.getUserAgent() + ' CentralDeObras/' + app.getVersion());

  janela = new BrowserWindow({
    width: 1280, height: 820, minWidth: 380, minHeight: 560, show: false,
    title: 'Central de Obras Sinasc', backgroundColor: '#1E1E1E', autoHideMenuBar: true,
    icon: path.join(PASTA, 'img', 'icone-512.png'),
    webPreferences: { contextIsolation: true, nodeIntegration: false, sandbox: true, plugins: true }
  });
  janela.removeMenu();
  janela.once('ready-to-show', () => { janela.maximize(); janela.show(); });
  // Links externos abrem no navegador; o app nunca sai da propria tela.
  janela.webContents.setWindowOpenHandler(({ url }) => { if (/^https:\/\//.test(url)) shell.openExternal(url); return { action: 'deny' }; });
  janela.webContents.on('will-navigate', (ev, url) => { if (url !== INICIO) ev.preventDefault(); });
  janela.webContents.on('will-attach-webview', ev => ev.preventDefault());
  // Ctrl com + - 0 ou com a roda do mouse: tambem funciona com o cursor dentro de um painel.
  const zoom = passo => janela.webContents.executeJavaScript('dispatchEvent(new CustomEvent(\'central-zoom\', { detail: ' + passo + ' })); 1');
  janela.webContents.on('before-input-event', (ev, tecla) => {
    if (tecla.type !== 'keyDown' || !tecla.control || tecla.alt) return;
    const passo = { '+': 1, '=': 1, '-': -1, '0': 0 }[tecla.key];
    if (passo !== undefined) { ev.preventDefault(); zoom(passo); }
  });
  janela.webContents.on('zoom-changed', (_, sentido) => zoom(sentido === 'in' ? 1 : -1));
  janela.loadURL(INICIO);
});
app.on('window-all-closed', () => app.quit());
