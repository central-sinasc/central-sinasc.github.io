/* Central de Obras Sinasc - tela do app (Windows, celular e navegador). */
(function () {
'use strict';
const raiz = document.getElementById('raiz');
const CHAVE = 'central.sessao';
const APARELHOS = 'central.aparelhos'; // liberacao deste aparelho, por usuario
const DIAS_SEM_CONTATO = 7;             // depois disso a copia local e apagada
const estado = { sessao: null, obras: [], conferidoEm: null, offline: false, tela: { nome: 'obras' } };
let urlAberta = null;     // blob: do arquivo em exibicao
let visorAberto = null;   // leitor de PDF ou planilha em exibicao
let passo = 0;            // descarta respostas de telas que ja foram trocadas

/* ---------- Utilidades ---------- */
function el(tag, props, ...filhos) {
  const n = document.createElement(tag);
  for (const [k, v] of Object.entries(props || {})) {
    if (v == null) continue;
    if (k.startsWith('on')) n.addEventListener(k.slice(2), v);
    else if (k === 'class') n.className = v;
    else if (k in n && k !== 'form') n[k] = v;
    else n.setAttribute(k, v);
  }
  n.append(...filhos.flat(Infinity).filter(f => f != null && f !== false));
  return n;
}
const dataHora = iso => new Date(iso).toLocaleString('pt-BR', { day: '2-digit', month: '2-digit', year: 'numeric', hour: '2-digit', minute: '2-digit' });
const tamanho = b => b ? (b < 1048576 ? Math.max(1, Math.round(b / 1024)) + ' KB' : (b / 1048576).toFixed(1).replace('.', ',') + ' MB') : '';
const plural = (n, um, varios) => n + ' ' + (n === 1 ? um : varios);
let relogioAviso;
function avisar(texto) {
  const a = document.getElementById('aviso');
  a.textContent = texto; a.hidden = false;
  clearTimeout(relogioAviso); relogioAviso = setTimeout(() => { a.hidden = true; }, 5000);
}

/* ---------- Copia local (para abrir sem internet) ---------- */
const banco = {
  abrir() {
    return this.p || (this.p = new Promise((ok, erro) => {
      const r = indexedDB.open('central', 1);
      r.onupgradeneeded = () => r.result.createObjectStore('dados');
      r.onsuccess = () => ok(r.result); r.onerror = () => erro(r.error);
    }));
  },
  async usar(modo, fn) {
    const db = await this.abrir();
    return new Promise((ok, erro) => {
      const t = db.transaction('dados', modo); const r = fn(t.objectStore('dados'));
      t.oncomplete = () => ok(r.result); t.onerror = t.onabort = () => erro(t.error);
    });
  },
  ler(k) { return this.usar('readonly', s => s.get(k)).catch(() => undefined); },
  gravar(k, v) { return this.usar('readwrite', s => s.put(v, k)).catch(() => {}); },
  limpar() { return this.usar('readwrite', s => s.clear()).catch(() => {}); }
};

/* ---------- Servico ---------- */
class Falha extends Error { constructor(codigo, msg) { super(msg); this.codigo = codigo; } }

async function pedir(acao, dados) {
  if (!window.CENTRAL.API_URL) throw new Falha('config', 'O serviço da Central ainda não foi ligado a este app.');
  const tokenUsado = estado.sessao && estado.sessao.token;
  let r;
  try {
    // text/plain evita a consulta previa de CORS, que o Apps Script nao responde
    const resp = await fetch(window.CENTRAL.API_URL, {
      method: 'POST', headers: { 'Content-Type': 'text/plain;charset=utf-8' },
      body: JSON.stringify({ acao, token: tokenUsado, ...dados })
    });
    r = await resp.json();
  } catch (e) { throw new Falha('rede', 'Sem conexão com a Central. Confira a internet e tente de novo.'); }
  if (r.ok) return r;
  if (r.codigo === 'sessao' && estado.sessao && estado.sessao.token === tokenUsado) await encerrar(r.mensagem);
  throw new Falha(r.codigo, r.mensagem);
}

/** A senha nunca sai do aparelho: vai so uma chave derivada dela. */
async function derivar(usuario, senha) {
  const cod = new TextEncoder();
  const base = await crypto.subtle.importKey('raw', cod.encode(senha.normalize('NFC')), 'PBKDF2', false, ['deriveBits']);
  const bits = await crypto.subtle.deriveBits({
    name: 'PBKDF2', hash: 'SHA-256', iterations: 600000,
    salt: cod.encode('central-de-obras-sinasc|' + usuario.trim().toLowerCase())
  }, base, 256);
  return [...new Uint8Array(bits)].map(b => b.toString(16).padStart(2, '0')).join('');
}

const aparelhos = () => { try { return JSON.parse(localStorage.getItem(APARELHOS)) || {}; } catch (e) { return {}; } };
const nomeUsuario = u => u.trim().toLowerCase();
function senhaFraca(senha, usuario) {
  const s = senha.toLowerCase();
  return senha.length < 10 ? 'Use uma senha com pelo menos 10 caracteres.'
    : new Set(s).size < 5 || s.includes('sinasc') || (usuario.length > 2 && s.includes(usuario)) || /^(0?123456789|senha|qwerty)/.test(s)
      ? 'Senha fácil de adivinhar. Não use o seu usuário, "sinasc" nem sequências.' : '';
}
/** Aparelho perdido ou de alguem bloqueado nao guarda os dados para sempre. */
async function apagarSeVencido() {
  if (estado.conferidoEm && Math.abs(Date.now() - new Date(estado.conferidoEm)) < DIAS_SEM_CONTATO * 86400000) return;
  estado.obras = []; estado.conferidoEm = null;
  await banco.limpar();
}

async function iniciarSessao(r) {
  await banco.limpar();
  estado.sessao = { token: r.token, pessoa: r.pessoa };
  localStorage.setItem(CHAVE, JSON.stringify(estado.sessao));
  estado.obras = []; estado.conferidoEm = null;
  ir({ nome: 'obras' });
  await atualizar(null, true);
}

async function encerrar(mensagem) {
  estado.sessao = null; estado.obras = []; estado.conferidoEm = null;
  localStorage.removeItem(CHAVE);
  soltarArquivo();
  telaEntrar(false, mensagem);
  await banco.limpar();
}

async function sair() {
  try { await pedir('sair'); } catch (e) { /* sem internet: sai do aparelho mesmo assim */ }
  if (estado.sessao) await encerrar();
}

/* ---------- Atualizacao ---------- */
async function atualizar(obraId, silencioso) {
  const token = estado.sessao && estado.sessao.token;
  if (!token) return;
  document.querySelectorAll('[data-atualizar]').forEach(b => { b.disabled = true; b.lastChild.textContent = 'Atualizando…'; });
  try {
    const r = await pedir('obras', obraId ? { obra: obraId } : {});
    if (!estado.sessao || estado.sessao.token !== token) return;
    const antes = versoes();
    if (obraId) {
      const nova = r.obras[0];
      estado.obras = nova ? estado.obras.map(o => o.id === obraId ? nova : o) : estado.obras.filter(o => o.id !== obraId);
    } else { estado.obras = r.obras; estado.conferidoEm = r.conferidoEm; }
    estado.offline = false;
    await banco.gravar('obras', { obras: estado.obras, conferidoEm: estado.conferidoEm });
    const depois = versoes();
    const novos = Object.keys(depois).filter(k => antes[k] !== depois[k]).length;
    redesenhar();
    if (!silencioso) avisar(novos ? plural(novos, 'painel com versão nova.', 'painéis com versão nova.') : 'Tudo atualizado. Nenhuma versão nova.');
  } catch (e) {
    if (e.codigo === 'sessao') return;
    if (e.codigo === 'rede') {
      estado.offline = true; await apagarSeVencido();
      if (!estado.sessao || estado.sessao.token !== token) return;
      if (!estado.obras.length && estado.tela.nome !== 'obras') { ir({ nome: 'obras' }); return avisar(e.message); }
    }
    redesenhar();
    if (!silencioso || !estado.obras.length) avisar(e.message);
  }
}
function versoes() { const m = {}; estado.obras.forEach(o => o.paineis.forEach(p => { m[o.id + p.id] = p.versao; })); return m; }

/** Depois de atualizar, mantem a pessoa onde estava. Painel aberto so recarrega se mudou. */
function redesenhar() {
  const t = estado.tela;
  const obra = estado.obras.find(o => o.id === t.obra);
  if (t.obra && !obra && !estado.offline) return ir({ nome: 'obras' });
  if (t.nome === 'painel') {
    const p = obra && obra.paineis.find(x => x.id === t.painel);
    if (p && p.versao !== t.versao) return ir({ nome: 'painel', obra: t.obra, painel: t.painel });
    return liberarBotoes();
  }
  if (t.nome === 'senha') return; // nao apaga o que a pessoa esta digitando
  if (t.nome === 'pasta' || t.nome === 'arquivo') return liberarBotoes();
  const rolagem = document.querySelector('main') ? document.querySelector('main').scrollTop : 0;
  ir(t);
  if (rolagem) document.querySelector('main').scrollTop = rolagem;
}
function liberarBotoes() {
  document.querySelectorAll('[data-atualizar]').forEach(b => { b.disabled = false; b.lastChild.textContent = b.dataset.atualizar; });
}

/* ---------- Telas ---------- */
function ir(tela) {
  estado.tela = tela; passo++;
  soltarArquivo();
  ({ obras: telaObras, grupo: telaGrupo, obra: telaObra, painel: telaPainel, pasta: telaPasta, arquivo: telaArquivo, senha: () => telaEntrar('alterar') })[tela.nome](tela, passo);
}
function soltarArquivo() { if (visorAberto) { visorAberto.fechar(); visorAberto = null; } if (urlAberta) { URL.revokeObjectURL(urlAberta); urlAberta = null; } }

/* ---------- Icones (traco unico, 24 x 24) ---------- */
const TRACOS = {
  pista: 'M4 21 9 3M20 21 15 3M12 4v3M12 10.5v3M12 17v4',
  mapa: 'M9 4 3 6.5V20l6-2.5 6 2.5 6-2.5V4l-6 2.5zM9 4v13.5M15 6.5V20',
  barras: 'M4 20h16M7 16v-5M12 16V5M17 16V8',
  calendario: 'M4 6h16v14H4zM4 10.5h16M8 3v4M16 3v4',
  camera: 'M3 8h4l2-3h6l2 3h4v11H3zM12 16.5a3.5 3.5 0 1 0 0-7 3.5 3.5 0 0 0 0 7z',
  cone: 'M10.2 3h3.6L18 19H6zM8.4 10h7.2M7.3 14.5h9.4M3 19.5h18',
  prancheta: 'M6 5h12v16H6zM9 3h6v4H9zM9 12h6M9 16h4',
  pasta: 'M3 6h6l2 2.5h10V19H3z',
  arquivo: 'M6 3h8l4 4v14H6zM14 3v4h4',
  olho: 'M2 12s3.6-6.5 10-6.5S22 12 22 12s-3.6 6.5-10 6.5S2 12 2 12zM12 15a3 3 0 1 0 0-6 3 3 0 0 0 0 6z',
  olhoFechado: 'M2 12s3.6-6.5 10-6.5S22 12 22 12s-3.6 6.5-10 6.5S2 12 2 12zM12 15a3 3 0 1 0 0-6 3 3 0 0 0 0 6zM4 3l16 18',
  inicio: 'M3 11.5 12 4l9 7.5M6 9.5V20h12V9.5',
  chave: 'M12 14a4 4 0 1 1-8 0 4 4 0 0 1 8 0zM11 11.5 20 3M16.5 6.5l3 3M14 9l2 2',
  sair: 'M14 4H5v16h9M10 12h11M17 8l4 4-4 4',
  atualizar: 'M20 12a8 8 0 1 1-2.6-5.9L20 8.5M20 3v5.5h-5.5',
  imprimir: 'M7 9V3h10v6M7 17H4V9h16v8h-3M7 14h10v7H7z',
  baixar: 'M12 3v12M7 10.5l5 5 5-5M4 20h16',
  voltar: 'M15 5l-7 7 7 7', seta: 'M9 5l7 7-7 7', menos: 'M5 12h14', mais: 'M12 5v14M5 12h14',
  cheia: 'M4 9V4h5M20 9V4h-5M4 15v5h5M20 15v5h-5'
};
function icone(nome) {
  const s = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
  s.setAttribute('viewBox', '0 0 24 24'); s.setAttribute('aria-hidden', 'true'); s.setAttribute('class', 'icone');
  const p = document.createElementNS('http://www.w3.org/2000/svg', 'path');
  p.setAttribute('d', TRACOS[nome] || TRACOS.arquivo); s.append(p); return s;
}
const iconePainel = p => p.tipo === 'site' ? 'camera' : /mapa/i.test(p.nome) ? 'mapa' : /cronograma/i.test(p.nome) ? 'calendario' : 'barras';
const placa = nome => el('span', { class: 'placa', 'aria-hidden': 'true' }, icone(nome in TRACOS ? nome : 'pista'));
const dataPainel = p => p.publicadoEm ? 'Atualizado em ' + dataHora(p.publicadoEm) : 'Dados ao vivo';

/* ---------- Zoom ---------- */
const ZOOM = 'central.zoom';
const NIVEIS = [30, 40, 50, 60, 70, 80, 90, 100, 110, 125, 150, 175, 200, 300, 400];
const zooms = () => { try { return JSON.parse(localStorage.getItem(ZOOM)) || {}; } catch (e) { return {}; } };
let zoomAtual = null; // { mudar(passo) } da tela aberta
/** Botoes de - e +. O tamanho escolhido fica guardado para cada painel e para as telas da Central. */
function controleZoom(chave, aplicar) {
  let valor = zooms()[chave] || 100;
  const mostra = el('button', { class: 'valor', title: 'Voltar para 100%', onclick: () => mudar(0) });
  const usar = () => { mostra.textContent = valor + '%'; menos.disabled = valor <= NIVEIS[0]; mais.disabled = valor >= NIVEIS[NIVEIS.length - 1]; aplicar(valor / 100); };
  const mudar = passo => {
    valor = passo ? NIVEIS[Math.max(0, Math.min(NIVEIS.length - 1, NIVEIS.indexOf(valor) + passo))] : 100;
    localStorage.setItem(ZOOM, JSON.stringify({ ...zooms(), [chave]: valor })); usar();
  };
  const menos = el('button', { title: 'Diminuir', 'aria-label': 'Diminuir', onclick: () => mudar(-1) }, icone('menos'));
  const mais = el('button', { title: 'Aumentar', 'aria-label': 'Aumentar', onclick: () => mudar(1) }, icone('mais'));
  zoomAtual = { mudar }; usar();
  return el('div', { class: 'zoom', role: 'group', 'aria-label': 'Tamanho da tela' }, menos, mostra, mais);
}
addEventListener('keydown', ev => {
  if (!zoomAtual || !(ev.ctrlKey || ev.metaKey)) return;
  const passo = { '+': 1, '=': 1, '-': -1, '0': 0 }[ev.key];
  if (passo !== undefined) { ev.preventDefault(); zoomAtual.mudar(passo); }
});
addEventListener('central-zoom', ev => { if (zoomAtual) zoomAtual.mudar(ev.detail); }); // atalhos vindos da janela do Windows

/* ---------- Entrada ---------- */
function campoSenha(id, preencher) {
  const campo = el('input', { id, type: 'password', autocomplete: preencher, required: true });
  const ver = el('button', { class: 'ver', type: 'button', 'aria-controls': id }, icone('olho'));
  const usar = aberta => {
    campo.type = aberta ? 'text' : 'password';
    ver.replaceChildren(icone(aberta ? 'olhoFechado' : 'olho'));
    ver.title = aberta ? 'Ocultar senha' : 'Mostrar senha'; ver.setAttribute('aria-label', ver.title);
  };
  ver.onclick = () => { usar(campo.type === 'password'); campo.focus(); };
  usar(false);
  return { campo, ocultar: () => usar(false), caixa: el('div', { class: 'senha' }, campo, ver) };
}

/** modo: false = entrar; 'codigo' = liberar aparelho; 'alterar' = trocar a senha. */
function telaEntrar(modo, mensagem) {
  const primeiro = modo === 'codigo', alterar = modo === 'alterar', nova = primeiro || alterar;
  zoomAtual = null;
  const erro = el('p', { class: 'erro', role: 'alert', hidden: !mensagem }, mensagem || '');
  const usuario = el('input', { id: 'usuario', autocomplete: 'username', autocapitalize: 'none', spellcheck: false, required: true });
  if (alterar && Object.keys(aparelhos()).length === 1) usuario.value = Object.keys(aparelhos())[0];
  const codigo = el('input', { id: 'codigo', autocomplete: 'one-time-code', autocapitalize: 'characters', spellcheck: false, required: true });
  const s1 = campoSenha('senha', primeiro ? 'new-password' : 'current-password'), s2 = campoSenha('repetir', 'new-password'), s3 = campoSenha('nova', 'new-password');
  const senha = s1.campo, repetir = s2.campo, escolhida = alterar ? s3.campo : senha;
  const botao = el('button', { class: 'principal', type: 'submit' }, primeiro ? 'Liberar aparelho e entrar' : alterar ? 'Alterar senha' : 'Entrar');
  const mostrar = t => { erro.textContent = t; erro.hidden = false; };
  const enviar = async ev => {
    ev.preventDefault(); erro.hidden = true;
    const fraca = nova && senhaFraca(escolhida.value, nomeUsuario(usuario.value));
    if (fraca) return mostrar(fraca);
    if (nova && escolhida.value !== repetir.value) return mostrar('As duas senhas não estão iguais.');
    s1.ocultar(); s2.ocultar(); s3.ocultar();
    const texto = botao.textContent; botao.disabled = true; botao.textContent = alterar ? 'Alterando…' : 'Entrando…';
    try {
      const chave = await derivar(usuario.value, senha.value);
      const r = await pedir(primeiro ? 'primeiroAcesso' : alterar ? 'trocarSenha' : 'entrar', { usuario: usuario.value, chave, nova: alterar ? await derivar(usuario.value, escolhida.value) : undefined, codigo: primeiro ? codigo.value : undefined, aparelho: primeiro ? undefined : aparelhos()[nomeUsuario(usuario.value)] });
      if (r.aparelho) localStorage.setItem(APARELHOS, JSON.stringify({ ...aparelhos(), [nomeUsuario(usuario.value)]: r.aparelho }));
      await iniciarSessao(r);
      if (alterar) avisar('Senha alterada. Nos outros aparelhos, entre com a senha nova.');
    } catch (e) { mostrar(!(e instanceof Falha) ? 'Não foi possível entrar neste aparelho.' : alterar && e.codigo === 'login' ? 'Usuário ou senha atual incorretos.' : e.message); botao.disabled = false; botao.textContent = texto; }
  };
  raiz.className = '';
  raiz.replaceChildren(el('div', { class: 'entrada' },
    el('div', { class: 'cena' }, pista(true), el('img', { src: 'img/logo-vertical.png', alt: 'Sinasc - Sinalizando Vias Preservando Vidas' })),
    el('form', { onsubmit: enviar },
      el('h1', {}, 'Central de Obras'),
      el('p', { class: 'apoio' }, primeiro ? 'Libere este aparelho com o código que o administrador gerou para você.' : alterar ? 'Troque a sua senha. Você precisa saber a atual.' : 'Entre para abrir os painéis e documentos das suas obras.'),
      el('label', { htmlFor: 'usuario' }, 'Usuário'), usuario,
      primeiro && [el('label', { htmlFor: 'codigo' }, 'Código de acesso'), codigo],
      el('label', { htmlFor: 'senha' }, alterar ? 'Senha atual' : 'Senha'), s1.caixa,
      alterar && [el('label', { htmlFor: 'nova' }, 'Senha nova'), s3.caixa, el('p', { class: 'dica' }, 'Pelo menos 10 caracteres.'), el('label', { htmlFor: 'repetir' }, 'Repita a senha nova'), s2.caixa],
      primeiro && [el('p', { class: 'dica' }, 'No primeiro acesso, crie uma com pelo menos 10 caracteres. Em um aparelho novo, repita a que você já usa.'), el('label', { htmlFor: 'repetir' }, 'Repita a senha'), s2.caixa],
      erro, botao,
      nova ? el('button', { class: 'trocar', type: 'button', onclick: () => estado.sessao ? ir({ nome: 'obras' }) : telaEntrar(false) }, estado.sessao ? 'Voltar para as obras' : 'Voltar para a entrada')
        : [el('button', { class: 'trocar', type: 'button', onclick: () => telaEntrar('alterar') }, 'Alterar senha'),
          el('button', { class: 'trocar', type: 'button', onclick: () => telaEntrar('codigo') }, 'Tenho um código de acesso'),
          el('p', { class: 'dica centro' }, 'Use o código no primeiro acesso, em aparelho novo ou se esqueceu a senha.')])));
  (usuario.value ? senha : usuario).focus();
}
/** A pista em perspectiva: mesma ideia das faixas da marca. */
function pista(andar) {
  const NS = 'http://www.w3.org/2000/svg', CORTE = 0.09, s = document.createElementNS(NS, 'svg');
  s.setAttribute('viewBox', '0 0 100 100'); s.setAttribute('preserveAspectRatio', 'none'); s.setAttribute('class', 'pista'); s.setAttribute('aria-hidden', 'true');
  const forma = cor => { const f = document.createElementNS(NS, 'path'); f.setAttribute('fill', cor); s.append(f); return f; };
  // x: distancia do eixo; d: distancia de quem olha (1 = beira da tela)
  const ponto = (x, d) => (50 + x / d).toFixed(3) + ' ' + (100 * (1 / d - CORTE) / (1 - CORTE)).toFixed(3);
  const trecho = (x1, x2, perto, longe) => 'M' + [ponto(x1, perto), ponto(x2, perto), ponto(x2, longe), ponto(x1, longe)].join('L') + 'Z';
  const LONGE = 1 / CORTE;
  forma('#2F2F2F').setAttribute('d', trecho(-49, 49, 1, LONGE));
  forma('#fff').setAttribute('d', trecho(-44, -41.5, 1, LONGE) + trecho(41.5, 44, 1, LONGE));
  const eixo = forma('#FFCC00');
  const desenhar = andado => {
    let d = '';
    for (let i = 1.12 - andado % 1.05; i < LONGE; i += 1.05) if (i + 0.6 > 1) d += trecho(-1.9, 1.9, Math.max(1, i), Math.min(LONGE, i + 0.6));
    eixo.setAttribute('d', d);
  };
  desenhar(0);
  if (andar && !matchMedia('(prefers-reduced-motion: reduce)').matches) {
    const inicio = performance.now(), TEMPO = 2600;
    const quadro = agora => { const t = Math.min(1, (agora - inicio) / TEMPO); desenhar(10.5 * (1 - Math.pow(1 - t, 3))); if (t < 1 && s.isConnected) requestAnimationFrame(quadro); };
    requestAnimationFrame(quadro);
  }
  return s;
}

/* ---------- Estrutura das telas ---------- */
const avisoOffline = () => estado.offline && el('div', { class: 'faixa' }, el('b', {}, 'Sem conexão. '), 'Mostrando o que está salvo neste aparelho' + (estado.conferidoEm ? ', conferido em ' + dataHora(estado.conferidoEm) : '') + '.');
const botaoAtualizar = (texto, obra) => el('button', { class: 'principal', 'data-atualizar': texto, onclick: () => atualizar(obra) }, icone('atualizar'), el('span', {}, texto));
const doGrupo = g => estado.obras.filter(o => o.grupo === g);
/** Obras soltas e grupos, na ordem do cadastro. */
function itens() {
  const vistos = new Set();
  return estado.obras.map(o => !o.grupo ? { obra: o } : vistos.has(o.grupo) ? null : (vistos.add(o.grupo), { grupo: o.grupo, obras: doGrupo(o.grupo) })).filter(Boolean);
}
const tituloObra = o => o.grupo ? o.grupo + ' ' + o.rotulo : o.nome;
const irObra = o => ir({ nome: 'obra', obra: o.id });

function menuLateral() {
  const t = estado.tela, aberta = estado.obras.find(o => o.id === t.obra);
  const link = (texto, ic, ativo, acao, classe) => el('button', { class: 'item ' + (classe || ''), 'aria-current': ativo ? 'page' : null, onclick: acao }, ic && icone(ic), el('span', {}, texto));
  return el('aside', { class: 'lado' },
    el('img', { src: 'img/logo-horizontal.png', alt: 'Sinasc' }),
    el('nav', { 'aria-label': 'Obras' },
      link('Início', 'inicio', t.nome === 'obras', () => ir({ nome: 'obras' })),
      itens().map(i => i.obra ? link(i.obra.nome, i.obra.icone || 'pista', aberta === i.obra, () => irObra(i.obra)) : [
        link(i.grupo, 'pista', t.grupo === i.grupo, () => ir({ nome: 'grupo', grupo: i.grupo })),
        (t.grupo === i.grupo || (aberta && aberta.grupo === i.grupo)) && i.obras.map(o => link(o.rotulo, null, aberta === o, () => irObra(o), 'filho'))])),
    el('div', { class: 'conta' }, el('span', {}, estado.sessao.pessoa.nome),
      el('button', { onclick: () => ir({ nome: 'senha' }) }, icone('chave'), el('span', {}, 'Alterar senha')),
      el('button', { onclick: sair }, icone('sair'), el('span', {}, 'Sair'))));
}

/** Pagina com menu ao lado (some no celular) e cabecalho escuro. */
function pagina({ titulo, sub, voltar, acoes, pistaNoTopo }, ...conteudo) {
  const dentro = el('div', { class: 'dentro' }, ...conteudo);
  const zoom = controleZoom('telas', z => { dentro.style.zoom = z; });
  raiz.className = 'com-menu';
  raiz.replaceChildren(menuLateral(), el('div', { class: 'corpo' },
    el('header', { class: 'topo' + (pistaNoTopo ? ' grande' : '') }, pistaNoTopo && pista(),
      el('img', { class: 'logo-celular', src: 'img/logo-horizontal.png', alt: 'Sinasc' }),
      voltar && el('button', { class: 'volta', onclick: voltar.acao }, icone('voltar'), el('span', {}, voltar.texto)),
      el('div', { class: 'onde' }, el('h1', {}, titulo), sub && el('p', {}, sub)),
      el('div', { class: 'acoes' }, zoom, acoes)),
    ...[avisoOffline()].filter(Boolean), el('main', {}, dentro)));
}

/** Leitor em tela inteira: barra fina, sem menu, para sobrar espaco. */
function telaLeitor({ titulo, sub, voltar, acoes, zoom }, leitor) {
  zoomAtual = null;
  const cheia = el('button', { title: 'Tela cheia', 'aria-label': 'Tela cheia', class: 'so-icone', hidden: !document.fullscreenEnabled, onclick: () => document.fullscreenElement ? document.exitFullscreen() : document.documentElement.requestFullscreen() }, icone('cheia'));
  raiz.className = '';
  raiz.replaceChildren(el('header', { class: 'barra' },
    el('button', { class: 'volta', onclick: voltar }, icone('voltar'), el('span', {}, 'Voltar')),
    el('div', { class: 'onde' }, el('h1', {}, titulo), sub && el('p', {}, sub)),
    el('div', { class: 'acoes' }, zoom && zoom(), cheia, acoes)), ...[avisoOffline()].filter(Boolean), leitor);
}

const linhaPainel = (o, p) => el('button', { class: 'painel', onclick: () => ir({ nome: 'painel', obra: o.id, painel: p.id }) }, icone(iconePainel(p)), el('span', {}, el('strong', {}, p.nome), el('small', {}, dataPainel(p))), icone('seta'));
const linhaLote = o => el('button', { class: 'painel', onclick: () => irObra(o) }, icone('pista'), el('span', {}, el('strong', {}, o.rotulo), el('small', {}, o.contrato ? 'Contrato ' + o.contrato : plural(o.paineis.length, 'painel', 'painéis'))), icone('seta'));

function telaObras() {
  const lista = itens();
  pagina({ titulo: 'Suas obras', sub: estado.conferidoEm && 'Conferido em ' + dataHora(estado.conferidoEm), pistaNoTopo: true,
    acoes: [botaoAtualizar('Atualizar tudo'), el('button', { class: 'sair-celular', title: 'Alterar senha', onclick: () => ir({ nome: 'senha' }) }, icone('chave'), el('span', {}, 'Alterar senha')), el('button', { class: 'sair-celular', onclick: sair }, icone('sair'), el('span', {}, 'Sair'))] },
  lista.length ? el('div', { class: 'obras' }, lista.map(i => {
    const o = i.obra;
    const abrir = o ? () => irObra(o) : () => ir({ nome: 'grupo', grupo: i.grupo });
    return el('section', { class: 'obra' },
      el('button', { class: 'cabeca', onclick: abrir }, placa(o ? o.icone : 'pista'),
        el('span', {}, el('h2', {}, o ? o.nome : i.grupo), el('small', {}, o ? (o.contrato ? 'Contrato ' + o.contrato : '') : plural(i.obras.length, 'lote', 'lotes')))),
      o ? o.paineis.map(p => linhaPainel(o, p)) : i.obras.map(linhaLote),
      o && !o.paineis.length && el('p', { class: 'vazio' }, 'Nenhum painel publicado ainda.'),
      o && o.documentos.length > 0 && el('button', { class: 'docs', onclick: abrir }, icone('pasta'), el('span', {}, 'Documentos')));
  })) : el('p', { class: 'vazio' }, estado.conferidoEm ? 'Nenhuma obra liberada para o seu usuário. Fale com o administrador da Central.' : 'Buscando suas obras…'));
}

function telaGrupo(t) {
  const obras = doGrupo(t.grupo);
  if (!obras.length) return ir({ nome: 'obras' });
  pagina({ titulo: t.grupo, sub: 'Escolha o lote', voltar: { texto: 'Suas obras', acao: () => ir({ nome: 'obras' }) }, acoes: [botaoAtualizar('Atualizar tudo')] },
    el('div', { class: 'obras' }, obras.map(o => el('section', { class: 'obra' },
      el('button', { class: 'cabeca', onclick: () => irObra(o) }, placa('pista'), el('span', {}, el('h2', {}, o.rotulo), el('small', {}, o.contrato ? 'Contrato ' + o.contrato : ''))),
      o.paineis.map(p => linhaPainel(o, p))))));
}

function telaObra(t) {
  const o = estado.obras.find(x => x.id === t.obra);
  if (!o) return ir({ nome: 'obras' });
  pagina({ titulo: tituloObra(o), sub: o.contrato && 'Contrato ' + o.contrato,
    voltar: o.grupo ? { texto: o.grupo, acao: () => ir({ nome: 'grupo', grupo: o.grupo }) } : { texto: 'Suas obras', acao: () => ir({ nome: 'obras' }) },
    acoes: [botaoAtualizar('Atualizar esta obra', o.id)] },
  el('div', { class: 'duas' },
    el('section', {}, el('h2', {}, 'Painéis'), o.paineis.length
      ? el('div', { class: 'quadros' }, o.paineis.map(p => el('button', { class: 'quadro', onclick: () => ir({ nome: 'painel', obra: o.id, painel: p.id }) }, placa(iconePainel(p)), el('strong', {}, p.nome), el('small', {}, dataPainel(p)))))
      : el('p', { class: 'vazio' }, 'Os painéis desta obra ainda não foram publicados na Central.')),
    el('section', {}, el('h2', {}, 'Documentos'), o.documentos.length
      ? el('div', { class: 'linhas' }, o.documentos.map(d => el('button', { class: 'linha', onclick: () => ir(d.tipo === 'pasta'
          ? { nome: 'pasta', obra: o.id, caminho: [{ id: d.id, nome: d.nome }] }
          : { nome: 'arquivo', obra: o.id, id: d.id, titulo: d.nome, volta: { nome: 'obra', obra: o.id } }) }, icone(d.tipo === 'pasta' ? 'pasta' : 'arquivo'), el('span', {}, d.nome), icone('seta'))))
      : el('p', { class: 'vazio' }, 'Nenhuma pasta de documentos ligada a esta obra.'))));
}
// Permite imprimir o painel, que roda isolado do app e sem acesso ao login.
const PONTE = '<script>addEventListener("message",function(e){if(e.source===parent&&e.data==="central:imprimir")print()})<\/script>';

async function telaPainel(t, meu) {
  const o = estado.obras.find(x => x.id === t.obra);
  const p = o && o.paineis.find(x => x.id === t.painel);
  if (!p) return ir({ nome: 'obras' });
  t.versao = p.versao;
  const leitor = el('div', { class: 'leitor' }, el('p', { class: 'espera' }, 'Abrindo painel…'));
  const imprimir = el('button', { disabled: true, hidden: p.tipo === 'site' }, icone('imprimir'), el('span', {}, 'Imprimir'));
  let quadro = null, escala = 1;
  // Diminuir da mais area ao painel, entao aparecem mais dados na mesma tela.
  const ajustar = z => { escala = z; if (quadro) Object.assign(quadro.style, { width: 100 / z + '%', height: 100 / z + '%', transform: 'scale(' + z + ')' }); };
  const recarregar = p.tipo === 'site' ? el('button', { class: 'principal', onclick: () => ir(t) }, icone('atualizar'), el('span', {}, 'Atualizar')) : botaoAtualizar('Atualizar', o.id);
  telaLeitor({ titulo: p.nome, sub: tituloObra(o) + ', ' + dataPainel(p).toLowerCase(), voltar: () => irObra(o), zoom: () => controleZoom(p.id, ajustar), acoes: [imprimir, recarregar] }, leitor);
  try {
    if (p.tipo === 'site') {
      const r = await pedir('painel', { obra: o.id, painel: p.id });
      if (meu !== passo) return;
      // Site do proprio projeto: outra origem, sem alcance ao login da Central. As regras e o acesso sao dele.
      quadro = el('iframe', { title: p.nome, sandbox: 'allow-scripts allow-same-origin allow-forms allow-modals allow-downloads allow-popups' });
      quadro.src = r.url; ajustar(escala);
      return leitor.replaceChildren(quadro);
    }
    const chave = 'painel:' + p.id;
    let salvo = await banco.ler(chave);
    if (!salvo || salvo.versao !== p.versao) {
      try {
        const token = estado.sessao.token;
        const r = await pedir('painel', { obra: o.id, painel: p.id });
        if (!estado.sessao || estado.sessao.token !== token) return;
        salvo = { versao: r.versao, html: r.html, publicadoEm: r.publicadoEm };
        await banco.gravar(chave, salvo);
      } catch (e) {
        if (e.codigo !== 'rede' || !salvo) throw e;
        avisar('Sem conexão: esta é a versão de ' + dataHora(salvo.publicadoEm) + '.');
      }
    }
    if (meu !== passo) return;
    quadro = el('iframe', { title: p.nome, sandbox: 'allow-scripts allow-modals allow-downloads allow-popups', src: 'quadro.html' });
    ajustar(escala);
    imprimir.onclick = () => quadro.contentWindow.postMessage('central:imprimir', '*');
    // quadro.html recebe o painel ja isolado; assim a tela principal pode proibir codigo de fora.
    quadro.onload = () => {
      quadro.onload = () => { imprimir.disabled = false; };
      quadro.contentWindow.postMessage({ central: salvo.html + PONTE }, '*');
    };
    leitor.replaceChildren(quadro);
  } catch (e) { falhou(e, leitor, meu, t); }
}

function falhou(e, lugar, meu, tela) {
  if (meu !== passo || e.codigo === 'sessao') return;
  lugar.replaceChildren(el('div', { class: 'baixar' }, el('p', {}, e.message || 'Não foi possível abrir.'), el('button', { class: 'principal', onclick: () => ir(tela) }, 'Tentar de novo')));
}

async function telaPasta(t, meu) {
  const o = estado.obras.find(x => x.id === t.obra);
  if (!o) return ir({ nome: 'obras' });
  const atual = t.caminho[t.caminho.length - 1];
  const lista = el('div', { class: 'linhas' });
  const pe = el('div', {}, el('p', { class: 'vazio' }, 'Abrindo pasta…'));
  const voltar = () => t.caminho.length > 1 ? ir({ ...t, caminho: t.caminho.slice(0, -1) }) : irObra(o);
  const acima = t.caminho.length > 1 ? t.caminho[t.caminho.length - 2].nome : tituloObra(o);
  pagina({ titulo: atual.nome, sub: t.caminho.length > 1 && tituloObra(o), voltar: { texto: acima, acao: voltar },
    acoes: [el('button', { class: 'principal', onclick: () => ir(t) }, icone('atualizar'), el('span', {}, 'Atualizar pasta'))] }, lista, pe);
  const carregar = async inicio => {
    try {
      const r = await pedir('pasta', { obra: o.id, id: atual.id, inicio });
      if (meu !== passo) return;
      lista.append(...r.pastas.map(p => el('button', { class: 'linha', onclick: () => ir({ ...t, caminho: [...t.caminho, p] }) }, icone('pasta'), el('span', {}, p.nome), icone('seta'))),
        ...r.arquivos.map(a => el('button', { class: 'linha', onclick: () => ir({ nome: 'arquivo', obra: o.id, id: a.id, titulo: a.nome, volta: t }) }, icone('arquivo'), el('span', {}, a.nome), el('small', {}, tamanho(a.bytes)), el('small', {}, new Date(a.data).toLocaleDateString('pt-BR')))));
      pe.replaceChildren(r.proximo != null
        ? el('button', { class: 'principal mais', onclick: ev => { ev.target.disabled = true; carregar(r.proximo); } }, 'Mostrar mais arquivos')
        : lista.childElementCount ? '' : el('p', { class: 'vazio' }, 'Esta pasta está vazia.'));
    } catch (e) { falhou(e, pe, meu, t); }
  };
  carregar(0);
}

async function telaArquivo(t, meu) {
  const leitor = el('div', { class: 'leitor' }, el('p', { class: 'espera' }, 'Abrindo arquivo…'));
  const imprimir = el('button', { hidden: true }, icone('imprimir'), el('span', {}, 'Imprimir'));
  const baixar = el('button', { class: 'principal', hidden: true }, icone('baixar'), el('span', {}, 'Baixar'));
  const zoom = el('div', { hidden: true });
  telaLeitor({ titulo: t.titulo, voltar: () => ir(t.volta), zoom: () => zoom, acoes: [imprimir, baixar] }, leitor);
  try {
    const r = await pedir('arquivo', { obra: t.obra, id: t.id });
    if (meu !== passo) return;
    const bytes = Uint8Array.from(atob(r.base64), c => c.charCodeAt(0));
    const ehPdf = r.mime === 'application/pdf' || /\.pdf$/i.test(r.nome);
    const ehFoto = /^image\/(png|jpe?g|gif|webp|bmp)$/.test(r.mime);
    // Outros tipos (inclusive HTML) so podem ser baixados, nunca abertos dentro do app.
    urlAberta = URL.createObjectURL(new Blob([bytes], { type: ehPdf ? 'application/pdf' : ehFoto ? r.mime : 'application/octet-stream' }));
    const url = urlAberta;
    const salvar = () => el('a', { href: url, download: r.nome }).click();
    baixar.hidden = false; baixar.onclick = salvar;
    const baixarSo = texto => leitor.replaceChildren(el('div', { class: 'baixar' }, el('p', {}, texto), el('button', { class: 'principal', onclick: salvar }, 'Baixar ' + r.nome)));
    const planilha = !ehPdf && !ehFoto && VISOR.ehPlanilha(r.nome, r.mime);
    if (planilha || (ehPdf && !VISOR.pdfDoNavegador())) {
      let visor;
      try { visor = await (planilha ? VISOR.abrirPlanilha : VISOR.abrirPdf)(bytes, leitor, r.nome); }
      catch (e) {
        console.warn(e);
        if (meu === passo) baixarSo(/password/i.test(e.name + e.message) ? 'Este arquivo tem senha. Baixe para abrir.' : 'Não foi possível mostrar este arquivo aqui. Baixe para abrir.');
        return;
      }
      if (meu !== passo) return visor.fechar();
      visorAberto = visor;
      zoom.replaceWith(controleZoom(planilha ? 'planilhas' : 'pdf', visor.zoom));
      imprimir.hidden = false;
      imprimir.onclick = async () => { imprimir.disabled = true; try { await visor.imprimir(); } catch (e) { avisar(e.message || 'Não foi possível imprimir.'); } imprimir.disabled = false; };
    } else if (ehPdf) {
      const quadro = el('iframe', { title: r.nome, src: url });
      imprimir.hidden = false; imprimir.onclick = () => { quadro.contentWindow.focus(); quadro.contentWindow.print(); };
      leitor.replaceChildren(quadro);
    } else if (ehFoto) {
      imprimir.hidden = false; imprimir.onclick = () => window.print();
      const foto = el('img', { src: url, alt: r.nome });
      zoom.replaceWith(controleZoom('fotos', z => { foto.style.maxWidth = foto.style.maxHeight = 100 * z + '%'; foto.style.minWidth = z > 1 ? 100 * z + '%' : ''; if (z > 1) foto.style.maxHeight = 'none'; }));
      leitor.replaceChildren(el('div', { class: 'foto' }, foto));
    } else {
      baixarSo('Este arquivo abre no programa do seu aparelho.');
    }
  } catch (e) { falhou(e, leitor, meu, t); }
}

/* ---------- Inicio ---------- */
(async function () {
  try { estado.sessao = JSON.parse(localStorage.getItem(CHAVE)); } catch (e) { /* sessao ilegivel: pede login */ }
  if (!estado.sessao) return telaEntrar(false);
  const salvo = await banco.ler('obras');
  if (salvo) { estado.obras = salvo.obras; estado.conferidoEm = salvo.conferidoEm; }
  await apagarSeVencido();
  ir({ nome: 'obras' });
  atualizar(null, true);
})();
setInterval(() => { if (!document.hidden && estado.sessao) atualizar(null, true); }, 5 * 60000);
addEventListener('online', () => { if (estado.sessao) atualizar(null, true); });
})();
