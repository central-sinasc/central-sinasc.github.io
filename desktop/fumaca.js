// Teste rapido do programa do Windows, rodado no GitHub antes de montar o instalador.
const { app } = require('electron');
const erros = [];
const fim = falhas => { console.log(falhas.length ? 'FALHOU: ' + falhas.join(' | ') : 'PROGRAMA OK'); app.exit(falhas.length ? 1 : 0); };
setTimeout(() => fim(['demorou demais', ...erros]), 60000);
app.on('browser-window-created', (_, janela) => {
  janela.webContents.on('console-message', ev => { if (ev.level === 'error' || ev.level === 'warning') erros.push(ev.message); });
  janela.webContents.once('did-finish-load', async () => {
    try {
      const r = await janela.webContents.executeJavaScript(`(async () => {
        const f = [], ok = (n, c) => { if (!c) f.push(n); }, espera = ms => new Promise(s => setTimeout(s, ms));
        await espera(1000);
        ok('tela de entrada', document.querySelector('#usuario') && document.querySelector('#senha'));
        ok('logo', document.querySelector('.entrada img').naturalWidth > 0);
        ok('estilo', getComputedStyle(document.querySelector('button.principal')).backgroundColor === 'rgb(255, 204, 0)');
        ok('criptografia', !!(window.crypto && crypto.subtle));
        ok('sem acesso ao Windows', typeof require === 'undefined' && typeof process === 'undefined');
        ok('copia local', await new Promise(s => { const q = indexedDB.open('teste', 1); q.onsuccess = () => s(true); q.onerror = () => s(false); }));
        { const s = document.querySelector('#senha'), v = document.querySelector('.senha .ver'); v.click(); const aberta = s.type; v.click(); ok('mostrar senha', aberta === 'text' && s.type === 'password'); }
        ok('leitor de PDF do Windows', VISOR.pdfDoNavegador());
        { const d = document.createElement('div'); await VISOR.abrirPlanilha(new TextEncoder().encode('Item;Aço'), d, 'teste.csv'); ok('planilha abre', [...d.querySelectorAll('td')].map(x => x.textContent).join() === 'Item,Aço'); }
        // Usuario inventado: o servico real precisa responder que o aparelho nao foi liberado.
        document.querySelector('#usuario').value = 'teste-automatico'; document.querySelector('#senha').value = 'nao-existe-123';
        document.querySelector('button.principal').click();
        const aviso = () => document.querySelector('.erro').textContent;
        for (let i = 0; i < 50 && !aviso(); i++) await espera(500);
        ok('conversa com o servico (' + aviso() + ')', aviso().includes('ainda não foi liberado'));
        const q = document.createElement('iframe'); q.setAttribute('sandbox', 'allow-scripts'); q.src = 'quadro.html';
        const resposta = new Promise(s => { addEventListener('message', e => s(e.data)); setTimeout(() => s('sem resposta'), 8000); });
        q.onload = () => { q.onload = null; q.contentWindow.postMessage({ central: '<script>let v; try { v = localStorage.length + "exposto" } catch (e) { v = "isolado" } parent.postMessage(v, "*")<\\/script>' }, '*'); };
        document.body.append(q);
        const v = await resposta; ok('painel abre isolado (' + v + ')', v === 'isolado');
        return f;
      })()`);
      const mapa = await new Promise(s => {
        janela.webContents.session.webRequest.onCompleted({ urls: ['https://*.openstreetmap.org/*'] }, d => s(d.statusCode));
        setTimeout(() => s('sem resposta'), 10000);
        janela.webContents.executeJavaScript(`{
          const q = document.createElement('iframe'); q.setAttribute('sandbox', 'allow-scripts'); q.src = 'quadro.html';
          q.onload = () => { q.onload = null; q.contentWindow.postMessage({ central: '<img src="https://tile.openstreetmap.org/7/46/73.png">' }, '*'); };
          document.body.append(q);
        } 1`);
      });
      console.log('Fundo do mapa: ' + mapa);
      fim([...r, ...erros]); // o mapa so avisa: o OpenStreetMap pode recusar o endereco do GitHub
    } catch (e) { fim([String(e), ...erros]); }
  });
});
require('./main.js');