/* melhorias.js — carregue DEPOIS do script principal do index.html.
   Sobrescreve apenas algumas funções; o resto do site continua igual. */
(function(){
  let sim = null; // dados do simulado em andamento (null = treino normal)

  const hojeStr = () => new Date().toLocaleDateString("sv-SE"); // AAAA-MM-DD local

  /* ---------- 1. Chave estável por questão ----------
     Antes o histórico era salvo pela posição da questão no banco.
     Se você reordenasse o JSON, acertos/erros iam para a questão errada. */
  function chaveQ(q){
    return q._onlineId !== undefined ? "o_" + q._onlineId : "e_" + hashTexto(String(q.p));
  }
  function hist(q){ return dados.hist[chaveQ(q)]; }

  function migrar(){
    if(!dados.hist) dados.hist = {};
    if(!Array.isArray(dados.dias)) dados.dias = [];
    Object.keys(dados.hist).forEach(k => {
      if(!/^\d+$/.test(k)) return;               // só chaves antigas (numéricas)
      const q = BANCO[Number(k)];
      if(q){
        const nk = chaveQ(q), a = dados.hist[k], b = dados.hist[nk];
        dados.hist[nk] = b
          ? {acertos:a.acertos + b.acertos, erros:a.erros + b.erros, ultimo:b.ultimo}
          : a;
      }
      delete dados.hist[k];
    });
  }

  /* ---------- Explicações mais claras ----------
     - Variações "É incorreto afirmar que:" / "Julgue a frase como falsa:" explicam por que o gabarito é esse.
     - Questões sem explicação mostram um aviso útil em vez de um espaço vazio. */
  function melhorarExplicacoes(){
    const invertida = /^\s*(é incorreto afirmar que|julgue a frase como falsa)\s*:/i;
    BANCO.forEach(q => {
      if(q._explMelhorada) return;
      q._explMelhorada = true;
      const base = String(q.r || "").replace(/^\s*(certo|errado)\.?\s*/i, "").trim();
      if(q.tipo !== "multipla" && invertida.test(String(q.p))){
        q.r = q.c
          ? "Certo. A frase depois dos dois-pontos é, de fato, falsa. " + base
          : "Errado. A frase depois dos dois-pontos é verdadeira, então dizer que ela é incorreta ou falsa é um erro. " + base;
      } else if(!base){
        q.r = "Ainda não há explicação cadastrada para esta questão. Use o botão “Perguntar à IA” abaixo para entender o gabarito.";
      }
    });
  }

  window.ativarSessao = async function(nome){
    usuario = nome;
    localStorage.setItem("pmba_ultimo", nome);
    try { dados = JSON.parse(localStorage.getItem(chave())) || {hist:{}, sorteio:[]}; }
    catch(_){ dados = {hist:{}, sorteio:[]}; }

    document.getElementById("tela-login").classList.add("oculto");
    document.getElementById("menu").classList.remove("oculto");

    try { await integrarBancoOnline(); }
    catch(erro){ console.error("Erro ao integrar banco:", erro); }

    melhorarExplicacoes();
    migrar();
    sortearDia();
    salvar();
    mostrar("hoje");
  };

  // "Hoje": ordem totalmente aleatória a cada visita; o que você acertou nos últimos 3 dias vai para o final.
  window.sortearDia = function(){
    const limite = Date.now() - 3 * 24 * 3600 * 1000;
    const recentes = [], outras = [];
    BANCO.forEach(q => {
      const r = hist(q);
      const acertouHa = r && r.ultimo === "acerto" && r.ultimoAcerto && r.ultimoAcerto > limite;
      (acertouHa ? recentes : outras).push(q.id);
    });
    dados.sorteio = embaralhar(outras).concat(embaralhar(recentes));
  };

  window.telaHoje = function(){
    sortearDia();
    document.getElementById("tela-hoje").innerHTML =
      '<div class="caixa"><h2>Questões do dia</h2><p class="subtexto">Olá, <b>' + esc(usuario) +
      '</b>! A ordem muda toda vez que você entra. O que você acertou nos últimos 3 dias fica para o final (' +
      dados.sorteio.length + ' questões).</p>' +
      '<button class="btn" onclick="iniciar(dados.sorteio, true)">Começar bateria</button></div><div id="area-cartao"></div>';
  };


  window.telaRevisao = function(){
    const erradas = BANCO.filter(q => hist(q) && hist(q).ultimo === "erro").map(q => q.id);
    document.getElementById("tela-revisao").innerHTML =
      '<div class="caixa"><h2>Revisão de erros</h2><p class="subtexto">Você tem <b>' + erradas.length +
      '</b> questão(ões) pendente(s) de revisão. Elas saem da fila assim que você acerta.</p>' +
      (erradas.length ? '<button class="btn" onclick="iniciar([' + erradas.join(',') + '])">Revisar agora</button>' : '') +
      '</div><div id="area-cartao"></div>';
  };

  /* ---------- 2. Treino ampliado inclui as questões sem "prova" ---------- */
  window.telaTreinoAmpliado = function(){
    const ids = BANCO
      .filter(q => !(q.prova && q.prova.toUpperCase().includes("PMBA")))
      .map(q => q.id);
    document.getElementById("tela-ampliado").innerHTML =
      '<div class="caixa"><h2>Treino Ampliado</h2>' +
      '<p class="subtexto">Todas as questões que não são marcadas como prova da PMBA: as do próprio site e as de outros concursos e bancas.</p>' +
      '<p><b>' + ids.length + '</b> questão(ões) disponíveis.</p>' +
      (ids.length ? '<button class="btn" onclick="iniciar([' + ids.join(",") + '])">Começar treino ampliado</button>' : '') +
      '</div><div id="area-cartao"></div>';
  };

  /* ---------- 3. Simulado equilibrado + resultado por matéria ---------- */
  /* ---------- Ordem aleatória a cada bateria ----------
     - As questões são embaralhadas toda vez que você começa (ou mantém a ordem do "Hoje", que já vem sorteada).
     - Nas questões de múltipla escolha, as alternativas também mudam de posição a cada bateria. */
  function embaralharAlternativas(){
    const fixa = /^(todas|nenhuma|ambas|(iv|i{1,3})\b)/i; // "I e II, apenas", "todas as anteriores"... mantêm a ordem
    BANCO.forEach(q => {
      if(q.tipo !== "multipla" || !q.alternativas) return;
      if(!q._orig) q._orig = {alt: {...q.alternativas}, gab: q.gabarito, err: (q.ex && q.ex.erradas) ? {...q.ex.erradas} : null};
      const o = q._orig, letras = Object.keys(o.alt);
      if(letras.some(l => fixa.test(String(o.alt[l]).trim()))) return;
      const ordem = embaralhar(letras); // ordem[i] = letra original que vai para a posição i
      const novas = {}, novoErr = {};
      letras.forEach((nl, i) => {
        const ol = ordem[i];
        novas[nl] = o.alt[ol];
        if(o.err && o.err[ol] !== undefined) novoErr[nl] = o.err[ol];
        if(ol === o.gab) q.gabarito = nl;
      });
      q.alternativas = novas;
      if(q.ex && o.err) q.ex.erradas = novoErr;
    });
  }

  window.iniciar = function(lista, manterOrdem){
    sim = null;
    embaralharAlternativas();
    fila = manterOrdem ? lista.slice() : embaralhar(lista);
    pos = 0; respondido = false; acertouAtual = false; escolhaAtual = null;
    sessaoFeitas = 0; sessaoAcertos = 0;
    desenharCartao();
  };

  window.iniciarSimulado80 = function(){
    const grupos = {};
    BANCO.forEach(q => (grupos[q.m] = grupos[q.m] || []).push(q.id));
    const listas = Object.values(grupos).map(embaralhar);
    const sel = [];
    while(sel.length < 80 && listas.some(l => l.length)){
      listas.forEach(l => { if(l.length && sel.length < 80) sel.push(l.pop()); });
    }
    iniciar(sel);
    sim = {inicio: Date.now(), porMat: {}};
  };

  function resultadoSimulado(){
    const tela = telaQuestaoAtiva();
    const area = tela && tela.querySelector("#area-cartao");
    if(!area) return;
    const seg = Math.round((Date.now() - sim.inicio) / 1000);
    const tempo = Math.floor(seg / 60) + "min " + String(seg % 60).padStart(2, "0") + "s";
    const pct = sessaoFeitas ? Math.round(sessaoAcertos * 100 / sessaoFeitas) : 0;

    let h = '<div class="caixa"><h2>Simulado concluído 🎯</h2>' +
      '<p class="subtexto">Acertos: <b>' + sessaoAcertos + '</b> de <b>' + sessaoFeitas +
      '</b> (<b>' + pct + '%</b>) • Tempo: <b>' + tempo + '</b></p>';
    Object.entries(sim.porMat)
      .sort((a, b) => a[1].a / a[1].t - b[1].a / b[1].t)
      .forEach(([m, s]) => {
        const p = Math.round(s.a * 100 / s.t);
        h += '<div class="linha"><span>' + esc(m) + '</span><small>' + s.a + '/' + s.t + ' (' + p + '%)</small></div>' +
             '<div class="barra"><div style="width:' + p + '%"></div></div>';
      });
    h += '<p class="subtexto" style="margin-top:14px">Matérias da mais fraca para a mais forte: comece a revisão por cima.</p>' +
      '<button class="btn" onclick="mostrar(\'revisao\')">Revisar erros</button>' +
      '<button class="btn claro" onclick="mostrar(\'simulado\')">Novo simulado</button></div>';
    area.innerHTML = h;
  }

  const _desenharCartao = window.desenharCartao;
  window.desenharCartao = function(){
    if(sim && pos >= fila.length){ resultadoSimulado(); return; }
    _desenharCartao();
  };

  /* ---------- julgar: histórico estável, dias de estudo e simulado ---------- */
  window.julgar = function(marcou){
    if(respondido || pos >= fila.length) return;
    const q = BANCO[fila[pos]];

    escolhaAtual = marcou;
    acertouAtual = q.tipo === "multipla"
      ? String(marcou).toUpperCase() === String(q.gabarito).toUpperCase()
      : marcou === q.c;

    respondido = true;
    sessaoFeitas++;
    if(acertouAtual) sessaoAcertos++;

    const k = chaveQ(q);
    const r = dados.hist[k] || {acertos:0, erros:0, ultimo:null};
    if(acertouAtual){ r.acertos++; r.ultimo = "acerto"; r.ultimoAcerto = Date.now(); } else { r.erros++; r.ultimo = "erro"; }
    dados.hist[k] = r;

    if(!Array.isArray(dados.dias)) dados.dias = [];
    const d = hojeStr();
    if(!dados.dias.includes(d)) dados.dias.push(d);

    if(sim){
      const s = sim.porMat[q.m] || (sim.porMat[q.m] = {a:0, t:0});
      s.t++; if(acertouAtual) s.a++;
    }

    salvar();
    desenharCartao();
  };

  /* ---------- 4. Painel com sequência de dias e cobertura ---------- */
  function sequencia(){
    const set = new Set(dados.dias || []);
    const d = new Date();
    if(!set.has(d.toLocaleDateString("sv-SE"))) d.setDate(d.getDate() - 1);
    let n = 0;
    while(set.has(d.toLocaleDateString("sv-SE"))){ n++; d.setDate(d.getDate() - 1); }
    return n;
  }

  window.telaPainel = function(){
    migrar();
    let ac = 0, er = 0;
    Object.values(dados.hist).forEach(r => { ac += r.acertos; er += r.erros; });
    const total = ac + er;
    const pct = total ? Math.round(ac * 100 / total) : 0;
    const vistas = BANCO.filter(q => hist(q)).length;

    let h = '<div class="caixa"><h2>Desempenho de ' + esc(usuario) + '</h2>' +
      '<p class="subtexto">Estatísticas acumuladas salvas localmente neste navegador.</p><div class="grade">' +
      '<div class="stat-card"><b>' + total + '</b><span>Respondidas</span></div>' +
      '<div class="stat-card ok-card"><b>' + ac + '</b><span>Acertos</span></div>' +
      '<div class="stat-card err-card"><b>' + er + '</b><span>Erros</span></div>' +
      '<div class="stat-card"><b>' + pct + '%</b><span>Aproveitamento</span></div>' +
      '<div class="stat-card"><b>' + sequencia() + '</b><span>Dias seguidos</span></div>' +
      '<div class="stat-card"><b>' + vistas + '/' + BANCO.length + '</b><span>Questões já vistas</span></div>' +
      '</div></div>';

    h += '<div class="caixa"><h3>Aproveitamento por matéria</h3>';
    NOMES_MAT.forEach(m => {
      let a = 0, e = 0;
      BANCO.filter(q => q.m === m).forEach(q => { const r = hist(q); if(r){ a += r.acertos; e += r.erros; } });
      const t = a + e, p = t ? Math.round(a * 100 / t) : 0;
      h += '<div class="linha"><span>' + esc(m) + '</span><small>' + a + ' acertos • ' + e + ' erros (' + p + '%)</small></div>' +
           '<div class="barra"><div style="width:' + p + '%"></div></div>';
    });
    h += '</div>';

    h += '<div class="caixa"><h3>Backup e gerenciamento</h3><p class="subtexto">Salve uma cópia do seu histórico em arquivo ou restaure quando precisar.</p>' +
      '<button class="btn" onclick="exportar()">Baixar backup (.json)</button>' +
      '<button class="btn claro" onclick="document.getElementById(\'arq-importar\').click()">Restaurar backup</button>' +
      '<input type="file" id="arq-importar" accept=".json" class="oculto" onchange="importar(event)">' +
      '<button class="btn cinza" onclick="zerar()">Zerar progresso</button></div>';

    document.getElementById("tela-painel").innerHTML = h;
  };

  /* ---------- Banco online tolerante a "dois JSONs colados" ----------
     Se o arquivo tiver vários objetos { ... } um depois do outro, junta as questões de todos. */
  function normalizarLista(lista){
    lista.forEach(q => {
      if(!q || typeof q !== "object") return;
      const t = String(q.tipo || "").toLowerCase().replace(/[\s-]+/g, "_");
      if(t === "multipla" || t === "multipla_escolha" || t === "múltipla" || t === "multipla_escolha_") q.tipo = "multipla";
    });
    return lista;
  }

  const _extrairLista = window.extrairLista;
  window.extrairLista = function(texto){
    try { return normalizarLista(_extrairLista(texto)); }
    catch(erroOriginal){
      const partes = [];
      let prof = 0, ini = -1, emTexto = false, escape = false;
      for(let i = 0; i < texto.length; i++){
        const ch = texto[i];
        if(emTexto){
          if(escape) escape = false;
          else if(ch === "\\") escape = true;
          else if(ch === '"') emTexto = false;
          continue;
        }
        if(ch === '"') emTexto = true;
        else if(ch === "{"){ if(prof === 0) ini = i; prof++; }
        else if(ch === "}"){
          prof--;
          if(prof === 0 && ini >= 0){ partes.push(texto.slice(ini, i + 1)); ini = -1; }
        }
      }
      if(partes.length < 2) throw erroOriginal;
      const todas = [];
      partes.forEach(p => todas.push(..._extrairLista(p)));
      return normalizarLista(todas);
    }
  };

  /* ---------- Vários arquivos de questões ----------
     Para adicionar um assunto novo, basta subir um .json na raiz do repositório e colocar o nome aqui. */
  const ARQUIVOS_BANCO = ["questoes-policiais.json", "questoes-direito-militar.json"];

  window.carregarBancoOnline = async function(){
    const base = URL_BANCO_ONLINE.slice(0, URL_BANCO_ONLINE.lastIndexOf("/") + 1);
    const todas = [], erros = [];
    let usouCache = false;

    for(const nome of ARQUIVOS_BANCO){
      const principal = nome === ARQUIVOS_BANCO[0];
      const chaveCache = principal ? CACHE_BANCO : CACHE_BANCO + "_" + nome;
      try {
        const resp = await fetch(base + nome + "?t=" + Date.now(), {cache: "no-store"});
        if(!resp.ok){
          if(resp.status === 404 && !principal) continue; // arquivo extra ainda não enviado: ignora
          throw new Error(nome + ": o GitHub respondeu com o erro " + resp.status + ".");
        }
        const texto = await resp.text();
        const lista = extrairLista(texto);
        try { localStorage.setItem(chaveCache, texto); } catch(_){}
        todas.push(...lista);
      } catch(erro){
        const motivo = (erro instanceof TypeError)
          ? nome + ": não foi possível conectar ao GitHub (sem internet, bloqueio de rede ou extensão/antivírus)."
          : (erro && erro.message ? (erro.message.startsWith(nome) ? erro.message : nome + ": " + erro.message) : String(erro));
        erros.push(motivo);
        try {
          const cache = localStorage.getItem(chaveCache);
          if(cache){ todas.push(...extrairLista(cache)); usouCache = true; }
        } catch(_){}
      }
    }

    BANCO_ONLINE = todas;
    const origem = erros.length === 0 ? "online" : ((usouCache || todas.length) ? "cache" : "nenhuma");
    return {questoes: todas, origem, erro: erros.length ? erros.join(" | ") : null};
  };

  /* ---------- 5. Atalhos não disparam com Ctrl/Alt/Cmd (Ctrl+C copiava e marcava "Certo") ---------- */
  window.addEventListener("keydown", e => {
    if(e.ctrlKey || e.metaKey || e.altKey) e.stopImmediatePropagation();
  }, true);
})();
