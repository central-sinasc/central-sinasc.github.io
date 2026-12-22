/* Leitores de PDF e de planilha que rodam dentro do app (o Chrome do Android nao abre PDF em tela embutida). */
window.VISOR = (function () {
'use strict';
const local = c => new URL('visor/' + c, document.baseURI).href;
const criar = (tag, classe, texto) => { const n = document.createElement(tag); if (classe) n.className = classe; if (texto != null) n.textContent = texto; return n; };
const pausa = () => new Promise(r => setTimeout(r));

/** No computador vale o leitor do proprio navegador; no celular ele nao existe ou mostra so a primeira pagina. */
const pdfDoNavegador = () => navigator.pdfViewerEnabled === true && !(navigator.maxTouchPoints > 1 && /Android|iPhone|iPad|Macintosh/.test(navigator.userAgent));

/* ---------- PDF ---------- */
let pdfjs;
async function abrirPdf(bytes, lugar) {
  if (!pdfjs) { pdfjs = await import(local('pdf.min.mjs')); pdfjs.GlobalWorkerOptions.workerSrc = local('pdf.worker.min.mjs'); }
  const tarefa = pdfjs.getDocument({ data: bytes.slice(), standardFontDataUrl: local('fontes/'), wasmUrl: local('wasm/') });
  const doc = await tarefa.promise;
  const rolo = criar('div', 'paginas'), marca = criar('div', 'numero');
  const modelo = (await doc.getPage(1)).getViewport({ scale: 1 });
  let escala = 1, fechado = false;
  const folhas = Array.from({ length: doc.numPages }, (_, i) => ({ n: i + 1, caixa: criar('div', 'folha'), w: modelo.width, h: modelo.height, perto: false, vez: 0, tarefa: null }));
  const largura = () => Math.max(120, (rolo.clientWidth - 16) * escala);
  const medir = f => { f.caixa.style.width = largura() + 'px'; f.caixa.style.height = largura() * f.h / f.w + 'px'; };

  async function desenhar(f) {
    const vez = ++f.vez;
    if (f.tarefa) f.tarefa.cancel();
    try {
      const pagina = await doc.getPage(f.n);
      if (fechado || vez !== f.vez || !f.perto) return;
      const v1 = pagina.getViewport({ scale: 1 });
      if (v1.width !== f.w || v1.height !== f.h) { f.w = v1.width; f.h = v1.height; medir(f); }
      let k = largura() / f.w * Math.min(3, window.devicePixelRatio || 1);
      k = Math.min(k, Math.sqrt(12e6 / (f.w * f.h))); // limite de memoria dos celulares
      const v = pagina.getViewport({ scale: k }), tela = criar('canvas');
      tela.width = Math.ceil(v.width); tela.height = Math.ceil(v.height);
      f.tarefa = pagina.render({ canvas: tela, viewport: v });
      await f.tarefa.promise;
      if (!fechado && vez === f.vez && f.perto) f.caixa.replaceChildren(tela);
    } catch (e) {
      if (e && e.name === 'RenderingCancelledException') return;
      if (vez === f.vez) f.caixa.replaceChildren(criar('p', 'espera', 'Não foi possível mostrar a página ' + f.n + '.'));
    }
  }
  const vigia = new IntersectionObserver(lista => lista.forEach(e => {
    const f = folhas[e.target.dataset.n - 1];
    if (e.isIntersecting === f.perto) return;
    f.perto = e.isIntersecting;
    if (f.perto) desenhar(f); else { f.vez++; if (f.tarefa) f.tarefa.cancel(); f.caixa.replaceChildren(); }
  }), { root: rolo, rootMargin: '100% 0px' });
  const contar = () => {
    const meio = rolo.scrollTop + rolo.clientHeight / 2;
    const f = folhas.find(x => x.caixa.offsetTop + x.caixa.offsetHeight >= meio) || folhas[folhas.length - 1];
    marca.textContent = f.n + ' de ' + folhas.length;
  };
  const refazer = () => {
    const y = rolo.scrollTop / (rolo.scrollHeight || 1), x = (rolo.scrollLeft + rolo.clientWidth / 2) / (rolo.scrollWidth || 1);
    folhas.forEach(medir);
    rolo.scrollTop = y * rolo.scrollHeight; rolo.scrollLeft = x * rolo.scrollWidth - rolo.clientWidth / 2;
    folhas.filter(f => f.perto).forEach(desenhar);
  };
  let antes = 0;
  const tamanho = new ResizeObserver(() => { if (rolo.clientWidth && rolo.clientWidth !== antes) { antes = rolo.clientWidth; refazer(); } });
  folhas.forEach(f => { f.caixa.dataset.n = f.n; rolo.append(f.caixa); });
  lugar.replaceChildren(rolo, marca);
  antes = rolo.clientWidth; folhas.forEach(medir); folhas.forEach(f => vigia.observe(f.caixa));
  rolo.addEventListener('scroll', contar, { passive: true }); contar(); tamanho.observe(rolo);

  let impressao = null;
  const limparImpressao = () => { if (impressao) { impressao.querySelectorAll('img').forEach(i => URL.revokeObjectURL(i.src)); impressao.remove(); impressao = null; } };
  return {
    zoom(z) { if (z !== escala) { escala = z; refazer(); } },
    async imprimir() {
      if (doc.numPages > 60) throw new Error('São ' + doc.numPages + ' páginas: baixe o arquivo para imprimir.');
      limparImpressao();
      const papel = criar('div', 'impressao');
      for (const f of folhas) {
        const pagina = await doc.getPage(f.n), v1 = pagina.getViewport({ scale: 1 });
        const v = pagina.getViewport({ scale: Math.min(2000 / Math.max(v1.width, v1.height), 4) }), tela = criar('canvas');
        tela.width = Math.ceil(v.width); tela.height = Math.ceil(v.height);
        await pagina.render({ canvas: tela, viewport: v, intent: 'print' }).promise;
        const img = criar('img'); img.src = URL.createObjectURL(await new Promise(r => tela.toBlob(r, 'image/jpeg', 0.92)));
        await img.decode(); papel.append(img); tela.width = 0;
        if (fechado) return;
      }
      impressao = papel; document.body.append(papel); window.print();
    },
    fechar() { fechado = true; vigia.disconnect(); tamanho.disconnect(); limparImpressao(); tarefa.destroy(); }
  };
}

/* ---------- Planilha ---------- */
let carregando;
const biblioteca = () => window.XLSX ? Promise.resolve() : carregando || (carregando = new Promise((ok, erro) => {
  const s = criar('script'); s.src = local('xlsx.full.min.js');
  s.onload = ok; s.onerror = () => { carregando = null; s.remove(); erro(new Error('biblioteca')); };
  document.head.append(s);
}));

const PALETA = ('000000 FFFFFF FF0000 00FF00 0000FF FFFF00 FF00FF 00FFFF 000000 FFFFFF FF0000 00FF00 0000FF FFFF00 FF00FF 00FFFF 800000 008000 000080 808000 800080 008080 C0C0C0 808080 9999FF 993366 FFFFCC CCFFFF 660066 FF8080 0066CC CCCCFF ' +
  '000080 FF00FF FFFF00 00FFFF 800080 800000 008080 0000FF 00CCFF CCFFFF CCFFCC FFFF99 99CCFF FF99CC CC99FF FFCC99 3366FF 33CCCC 99CC00 FFCC00 FF9900 FF6600 666699 969696 003366 339966 003300 333300 993300 993366 333399 333333').split(' ');
const BORDAS = { thin: '1px solid', hair: '1px dotted', dotted: '1px dotted', dashed: '1px dashed', dashDot: '1px dashed', dashDotDot: '1px dashed', medium: '2px solid', mediumDashed: '2px dashed', thick: '3px solid', double: '3px double' };
const filhos = (no, nome) => no ? [...no.children].filter(x => x.localName === nome) : [];
const filho = (no, nome) => filhos(no, nome)[0];
const ligado = no => !!no && !/^(0|false|none)$/.test(no.getAttribute('val') || '1');

/** Le cores, fontes, bordas e alinhamento direto do arquivo .xlsx (a biblioteca entrega so os valores). */
function lerEstilos(livro) {
  const arquivos = livro.files || {};
  const texto = nome => { const a = arquivos[nome] || arquivos['/' + nome]; if (!a) return ''; const c = a.content || a; return typeof c === 'string' ? c : new TextDecoder().decode(Uint8Array.from(c)); };
  const xml = nome => { const t = texto(nome); return t ? new DOMParser().parseFromString(t, 'application/xml').documentElement : null; };
  const raiz = xml('xl/styles.xml'), pasta = xml('xl/workbook.xml'), ligacoes = xml('xl/_rels/workbook.xml.rels');
  if (!raiz || !pasta || !ligacoes) return null;
  const alvos = {}; filhos(ligacoes, 'Relationship').forEach(r => { alvos[r.getAttribute('Id')] = r.getAttribute('Target'); });
  const caminho = t => t.startsWith('/') ? t.slice(1) : 'xl/' + t;
  const temaAlvo = Object.values(alvos).find(t => /theme/.test(t)), tema = temaAlvo && xml(caminho(temaAlvo));
  const cores = tema ? [...filho(filho(tema, 'themeElements'), 'clrScheme').children].map(c => c.firstElementChild.getAttribute('lastClr') || c.firstElementChild.getAttribute('val')) : [];
  [[0, 1], [2, 3]].forEach(([a, b]) => { [cores[a], cores[b]] = [cores[b], cores[a]]; }); // o Excel numera claro antes de escuro
  const cor = no => {
    if (!no) return '';
    const rgb = no.getAttribute('rgb'), ind = no.getAttribute('indexed'), tm = no.getAttribute('theme');
    const hex = rgb ? rgb.slice(-6) : tm != null ? cores[tm] : ind != null ? PALETA[ind] : '';
    if (!/^[0-9a-f]{6}$/i.test(hex || '')) return '';
    const t = Number(no.getAttribute('tint')) || 0;
    return 'rgb(' + [0, 2, 4].map(i => { const v = parseInt(hex.substr(i, 2), 16); return Math.round(t < 0 ? v * (1 + t) : v + (255 - v) * t); }).join(',') + ')';
  };
  const fontes = filhos(filho(raiz, 'fonts'), 'font').map(f => {
    const e = {}, tam = filho(f, 'sz'), risco = [];
    if (tam) e.fontSize = Number(tam.getAttribute('val')) * 4 / 3 + 'px';
    if (ligado(filho(f, 'b'))) e.fontWeight = '700';
    if (ligado(filho(f, 'i'))) e.fontStyle = 'italic';
    if (ligado(filho(f, 'u'))) risco.push('underline');
    if (ligado(filho(f, 'strike'))) risco.push('line-through');
    if (risco.length) e.textDecoration = risco.join(' ');
    const c = cor(filho(f, 'color')); if (c) e.color = c;
    return e;
  });
  const fundos = filhos(filho(raiz, 'fills'), 'fill').map(f => {
    const p = filho(f, 'patternFill'), g = filho(f, 'gradientFill');
    if (g) return cor(filho(filho(g, 'stop'), 'color'));
    return p && !/^(none|)$/.test(p.getAttribute('patternType') || '') ? cor(filho(p, p.getAttribute('patternType') === 'solid' ? 'fgColor' : 'bgColor')) : '';
  });
  const bordas = filhos(filho(raiz, 'borders'), 'border').map(b => {
    const e = {};
    [['left', 'borderLeft'], ['right', 'borderRight'], ['top', 'borderTop'], ['bottom', 'borderBottom']].forEach(([n, css]) => {
      const l = filho(b, n), tipo = l && BORDAS[l.getAttribute('style')];
      if (tipo) e[css] = tipo + ' ' + (cor(filho(l, 'color')) || '#000');
    });
    return e;
  });
  const formatos = filhos(filho(raiz, 'cellXfs'), 'xf').map(x => {
    const a = filho(x, 'alignment'), e = { ...fontes[x.getAttribute('fontId')], ...bordas[x.getAttribute('borderId')] };
    const f = fundos[x.getAttribute('fillId')]; if (f) e.background = f;
    if (a) {
      const h = a.getAttribute('horizontal'), v = a.getAttribute('vertical'), giro = Number(a.getAttribute('textRotation')) || 0;
      if (/^(left|right|center|justify)$/.test(h)) e.textAlign = h; else if (h === 'centerContinuous') e.textAlign = 'center';
      if (v) e.verticalAlign = v === 'center' ? 'middle' : v === 'top' ? 'top' : 'bottom';
      if (/^(1|true)$/.test(a.getAttribute('wrapText'))) e.whiteSpace = 'pre-wrap';
      if (Number(a.getAttribute('indent'))) e.paddingLeft = 3 + 9 * a.getAttribute('indent') + 'px';
      if (giro === 90 || giro === 180 || giro === 255) { e.writingMode = 'vertical-rl'; if (giro === 90) e.rotate = '180deg'; }
    }
    return e;
  });
  const porNome = {};
  filhos(filho(pasta, 'sheets'), 'sheet').forEach(s => { const id = [...s.attributes].find(a => a.localName === 'id' && a.prefix); porNome[s.getAttribute('name')] = id && alvos[id.value] ? caminho(alvos[id.value]) : ''; });
  const vista = filho(filho(pasta, 'bookViews'), 'workbookView');
  return {
    ativa: Number(vista && vista.getAttribute('activeTab')) || 0,
    temFiguras: nome => /<(?:\w+:)?(drawing|picture)\b/.test(texto(porNome[nome])),
    grade: nome => !/<(?:\w+:)?sheetView\b[^>]*showGridLines="(0|false)"/.test(texto(porNome[nome])),
    daAba(nome) {
      const mapa = new Map();
      for (const m of texto(porNome[nome]).matchAll(/<(?:\w+:)?c\s([^>]*)>/g)) {
        const r = /\br="([A-Z]+\d+)"/.exec(m[1]), s = /\bs="(\d+)"/.exec(m[1]);
        if (r && s && s[1] !== '0') mapa.set(r[1], formatos[s[1]]);
      }
      return { padrao: formatos[0] || {}, mapa };
    }
  };
}

const MESES = { January: 'janeiro', February: 'fevereiro', March: 'março', April: 'abril', May: 'maio', June: 'junho', July: 'julho', August: 'agosto', September: 'setembro', October: 'outubro', November: 'novembro', December: 'dezembro',
  Jan: 'jan', Feb: 'fev', Mar: 'mar', Apr: 'abr', Jun: 'jun', Jul: 'jul', Aug: 'ago', Sep: 'set', Oct: 'out', Nov: 'nov', Dec: 'dez',
  Sunday: 'domingo', Monday: 'segunda-feira', Tuesday: 'terça-feira', Wednesday: 'quarta-feira', Thursday: 'quinta-feira', Friday: 'sexta-feira', Saturday: 'sábado', Sun: 'dom', Mon: 'seg', Tue: 'ter', Wed: 'qua', Thu: 'qui', Fri: 'sex', Sat: 'sáb' };
const DATAS = { 'm/d/yy': 'dd/mm/yyyy', 'm/d/yy h:mm': 'dd/mm/yyyy hh:mm' };
/** Texto da celula como o Excel em portugues mostra: 1.234,50 e 22/12/2026. */
function escrever(c) {
  if (c.t === 'b') return c.v ? 'VERDADEIRO' : 'FALSO';
  if (c.t !== 'n') return c.w != null && c.t === 'e' ? c.w : String(c.v == null ? c.w || '' : c.v);
  const z = typeof c.z === 'string' ? c.z : 'General';
  if (XLSX.SSF.is_date(z)) {
    const t = DATAS[z] ? XLSX.SSF.format(DATAS[z], c.v) : c.w || '';
    return t.replace(/[A-Z][a-z]{2,8}/g, m => MESES[m] || m);
  }
  return (c.w != null ? c.w : String(c.v)).replace(/\d[\d.,]*/g, m => m.replace(/[.,]/g, x => x === '.' ? ',' : '.'));
}

async function abrirPlanilha(bytes, lugar, nome) {
  await biblioteca(); await pausa();
  const lerTexto = () => { try { return new TextDecoder('utf-8', { fatal: true }).decode(bytes); } catch (e) { return new TextDecoder('windows-1252').decode(bytes); } };
  const livro = /\.csv$/i.test(nome || '') ? XLSX.read(lerTexto(), { type: 'string', raw: true }) : XLSX.read(bytes, { type: 'array', cellStyles: true, cellNF: true, bookFiles: true });
  let estilos = null; try { estilos = lerEstilos(livro); } catch (e) { console.warn('estilos', e); }
  const info = (livro.Workbook && livro.Workbook.Sheets) || [];
  const abas = livro.SheetNames.filter((n, i) => livro.Sheets[n] && !(info[i] && info[i].Hidden));
  if (!abas.length) throw new Error('sem abas');
  const rolo = criar('div', 'planilha'), barra = criar('div', 'abas');
  barra.setAttribute('role', 'tablist');
  lugar.replaceChildren(criar('div', 'livro')); lugar.firstChild.append(rolo, barra); barra.hidden = abas.length < 2;
  let escala = 1, vigia = null, completar = () => {};
  const quadro = () => rolo.querySelector('table');

  function mostrar(nome) {
    if (vigia) vigia.disconnect();
    [...barra.children].forEach(b => b.setAttribute('aria-selected', String(b.textContent === nome)));
    const aba = livro.Sheets[nome], juntas = aba['!merges'] || [], cols = aba['!cols'] || [], lins = aba['!rows'] || [];
    const { padrao, mapa } = estilos ? estilos.daAba(nome) : { padrao: {}, mapa: new Map() };
    let ultL = -1, ultC = -1;
    for (const k in aba) if (k[0] !== '!' && aba[k].v != null && aba[k].v !== '') { const p = XLSX.utils.decode_cell(k); ultL = Math.max(ultL, p.r); ultC = Math.max(ultC, p.c); }
    juntas.forEach(m => { if (m.s.r <= ultL && m.s.c <= ultC) { ultL = Math.max(ultL, m.e.r); ultC = Math.max(ultC, m.e.c); } });
    completar = () => {};
    const aviso = estilos && estilos.temFiguras(nome) ? criar('p', 'nota', 'Esta aba tem imagem ou gráfico. Eles aparecem só no arquivo baixado.') : null;
    if (ultL < 0) return rolo.replaceChildren(aviso || criar('p', 'nota', 'Esta aba está vazia.'));
    ultC = Math.min(ultC, 255);
    const visC = []; for (let c = 0; c <= ultC; c++) if (!(cols[c] && cols[c].hidden)) visC.push(c);
    const linhaVisivel = r => !(lins[r] && lins[r].hidden);
    const inicioDe = new Map(), coberta = new Set();
    juntas.forEach(m => {
      if (m.s.r > ultL || m.s.c > ultC) return;
      const cs = visC.filter(c => c >= m.s.c && c <= m.e.c), rs = [];
      for (let r = m.s.r; r <= Math.min(m.e.r, ultL); r++) if (linhaVisivel(r)) rs.push(r);
      if (!cs.length || !rs.length) return;
      rs.forEach(r => cs.forEach(c => coberta.add(r + ',' + c)));
      coberta.delete(rs[0] + ',' + cs[0]);
      inicioDe.set(rs[0] + ',' + cs[0], { de: XLSX.utils.encode_cell(m.s), ate: XLSX.utils.encode_cell({ r: rs[rs.length - 1], c: cs[cs.length - 1] }), cs: cs.length, rs: rs.length });
    });
    const tabela = criar('table', !estilos || estilos.grade(nome) ? 'grade' : ''), grupo = criar('colgroup'), corpo = criar('tbody');
    let total = 0;
    visC.forEach(c => { const w = Math.round((cols[c] && cols[c].wpx) || 64); total += w; const g = criar('col'); g.style.width = w + 'px'; grupo.append(g); });
    tabela.style.width = total + 'px'; tabela.style.zoom = escala; Object.assign(tabela.style, { fontSize: padrao.fontSize || '' });
    tabela.append(grupo, corpo);
    const vazia = (r, c) => { const x = aba[XLSX.utils.encode_cell({ r, c })]; return !x || x.v == null || x.v === ''; };
    let prox = 0;
    const mais = n => {
      const bloco = document.createDocumentFragment();
      for (let feitas = 0; prox <= ultL && feitas < n; prox++) {
        if (!linhaVisivel(prox)) continue;
        feitas++;
        const tr = criar('tr'); tr.style.height = Math.round((lins[prox] && lins[prox].hpx) || 20) + 'px';
        visC.forEach((c, i) => {
          const pos = prox + ',' + c;
          if (coberta.has(pos)) return;
          const junta = inicioDe.get(pos), ref = junta ? junta.de : XLSX.utils.encode_cell({ r: prox, c });
          const cel = aba[ref], td = criar('td'), e = mapa.get(ref);
          if (junta) { td.colSpan = junta.cs; td.rowSpan = junta.rs; }
          if (cel && cel.v != null) {
            const t = escrever(cel);
            if (e && e.rotate) { const s = criar('span', 'girado', t); s.style.rotate = e.rotate; td.append(s); } else td.textContent = t;
            if (cel.t === 'n') td.style.textAlign = 'right'; else if (cel.t === 'b' || cel.t === 'e') td.style.textAlign = 'center';
            // como no Excel: texto comprido avanca sobre as vizinhas vazias
            if (cel.t === 's' && !junta && !(i + 1 < visC.length && vazia(prox, visC[i + 1]) && !coberta.has(prox + ',' + visC[i + 1]))) td.style.overflow = 'hidden';
          }
          if (e) { const { rotate, ...resto } = e; if (e.background) td.style.borderColor = e.background; Object.assign(td.style, resto); } // o preenchimento cobre a grade
          if (junta) { const fim = mapa.get(junta.ate); if (fim) { if (fim.borderRight) td.style.borderRight = fim.borderRight; if (fim.borderBottom) td.style.borderBottom = fim.borderBottom; } }
          tr.append(td);
        });
        bloco.append(tr);
      }
      corpo.append(bloco);
    };
    const pe = criar('p', 'nota', 'Mostrando mais linhas…');
    const conferir = () => { pe.hidden = prox > ultL; if (prox > ultL && vigia) vigia.disconnect(); };
    mais(150);
    rolo.replaceChildren(...[aviso, tabela, pe].filter(Boolean)); rolo.scrollTop = rolo.scrollLeft = 0;
    vigia = new IntersectionObserver(l => { if (l.some(x => x.isIntersecting)) { vigia.unobserve(pe); mais(150); conferir(); if (!pe.hidden) vigia.observe(pe); } }, { root: rolo, rootMargin: '600px' });
    conferir(); if (!pe.hidden) vigia.observe(pe);
    completar = () => { mais(Infinity); conferir(); };
  }
  abas.forEach(n => { const b = criar('button', '', n); b.setAttribute('role', 'tab'); b.onclick = () => mostrar(n); barra.append(b); });
  const ativa = estilos && livro.SheetNames[estilos.ativa];
  mostrar(abas.includes(ativa) ? ativa : abas[0]);
  return {
    zoom(z) { escala = z; if (quadro()) quadro().style.zoom = z; },
    async imprimir() { completar(); window.print(); },
    fechar() { if (vigia) vigia.disconnect(); }
  };
}

return { pdfDoNavegador, abrirPdf, abrirPlanilha, ehPlanilha: (nome, mime) => /\.(xlsx|xlsm|xlsb|xls|ods|csv)$/i.test(nome) || /spreadsheetml|ms-excel/.test(mime) };
})();
