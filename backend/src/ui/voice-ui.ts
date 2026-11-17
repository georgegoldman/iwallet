export function getVoiceWebUiHtml(): string {
  return `<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="UTF-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1.0" />
  <title>iWallet | Secure Wallet Infrastructure for AI Agents</title>
  <link rel="icon" type="image/svg+xml" href="data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' width='32' height='32' viewBox='0 0 24 24' fill='none'%3E%3Crect width='24' height='24' rx='6' fill='%2305060a'/%3E%3Cg stroke='%23f8fafc' stroke-width='2' stroke-linecap='round' stroke-linejoin='round'%3E%3Cpath d='M12 4L4 8l8 4 8-4-8-4z'/%3E%3Cpath d='M4 12l8 4 8-4'/%3E%3Cpath d='M4 16l8 4 8-4'/%3E%3C/g%3E%3C/svg%3E" />
  <style>
    :root {
      --bg: #03050a;
      --panel: rgba(11, 15, 27, 0.72);
      --border: rgba(120, 169, 255, 0.16);
      --gemini-blue: #4facfe;
      --gemini-violet: #9b72cb;
      --gemini-coral: #d96570;
      --alixir-cyan: #00f2fe;
      --emerald: #10b981;
      --text: #f8fafc;
      --muted: #94a3b8;
    }
    * { box-sizing: border-box; margin: 0; padding: 0; }
    body {
      font-family: 'Inter', -apple-system, BlinkMacSystemFont, sans-serif;
      background:
        radial-gradient(circle at 22% 20%, rgba(79, 172, 254, 0.12) 0%, transparent 45%),
        radial-gradient(circle at 78% 80%, rgba(155, 114, 203, 0.14) 0%, transparent 48%),
        var(--bg);
      color: var(--text);
      min-height: 100vh;
      display: flex;
      flex-direction: column;
      overflow-x: hidden;
    }

    header {
      padding: 16px 28px;
      border-bottom: 1px solid var(--border);
      display: flex;
      justify-content: space-between;
      align-items: center;
      backdrop-filter: blur(20px);
      background: rgba(3, 5, 10, 0.75);
      position: sticky;
      top: 0;
      z-index: 20;
    }
    .brand {
      display: flex;
      align-items: center;
      gap: 14px;
    }
    .brand-logo {
      width: 40px;
      height: 40px;
      border-radius: 12px;
      background: linear-gradient(135deg, var(--gemini-blue), var(--gemini-violet), var(--gemini-coral));
      display: flex;
      align-items: center;
      justify-content: center;
      font-weight: 800;
      font-size: 17px;
      color: #fff;
      box-shadow: 0 0 24px rgba(155, 114, 203, 0.55);
    }
    .brand h1 {
      font-size: 18px;
      font-weight: 700;
      background: linear-gradient(90deg, #fff, #cbd5e1);
      -webkit-background-clip: text;
      -webkit-text-fill-color: transparent;
    }
    .brand span {
      font-size: 12px;
      background: linear-gradient(90deg, var(--gemini-blue), var(--gemini-violet), var(--gemini-coral));
      -webkit-background-clip: text;
      -webkit-text-fill-color: transparent;
      display: block;
      font-weight: 600;
    }

    .seal-badge {
      display: flex;
      align-items: center;
      gap: 10px;
      background: rgba(16, 185, 129, 0.1);
      border: 1px solid rgba(16, 185, 129, 0.35);
      padding: 8px 14px;
      border-radius: 999px;
      font-size: 12px;
    }
    .seal-dot {
      width: 8px;
      height: 8px;
      border-radius: 50%;
      background: var(--emerald);
      box-shadow: 0 0 10px var(--emerald);
    }
    .seal-id {
      font-family: monospace;
      color: #a7f3d0;
    }
    .btn-seal {
      background: linear-gradient(135deg, var(--gemini-blue), var(--gemini-violet));
      color: #fff;
      border: none;
      padding: 8px 15px;
      border-radius: 999px;
      font-size: 12px;
      font-weight: 600;
      cursor: pointer;
      box-shadow: 0 0 18px rgba(79, 172, 254, 0.35);
      transition: transform 0.15s, box-shadow 0.15s;
    }
    .btn-seal:hover {
      transform: translateY(-1px);
      box-shadow: 0 0 26px rgba(155, 114, 203, 0.6);
    }

    main {
      flex: 1;
      max-width: 1280px;
      width: 100%;
      margin: 0 auto;
      padding: 24px;
      display: grid;
      grid-template-columns: 440px 1fr;
      gap: 24px;
    }
    @media (max-width: 960px) {
      main { grid-template-columns: 1fr; }
    }

    .card {
      background: var(--panel);
      border: 1px solid var(--border);
      border-radius: 24px;
      padding: 24px;
      backdrop-filter: blur(24px);
      display: flex;
      flex-direction: column;
      position: relative;
      overflow: hidden;
    }

    /* =============================================
       ALIXIR AI + GEMINI LIVE STAGE (LEFT COLUMN)
       ============================================= */
    .voice-center {
      align-items: center;
      text-align: center;
      justify-content: space-between;
      gap: 14px;
    }

    .stage-container {
      position: relative;
      width: 310px;
      height: 310px;
      display: flex;
      align-items: center;
      justify-content: center;
      margin: 4px auto;
      cursor: pointer;
      user-select: none;
    }

    /* Gemini Live fluid aurora blobs behind the Alixir sphere */
    .gemini-aurora {
      position: absolute;
      inset: 22px;
      border-radius: 50%;
      background: conic-gradient(
        from 0deg,
        #4285f4,
        #9b72cb,
        #d96570,
        #00f2fe,
        #4285f4
      );
      filter: blur(34px);
      opacity: 0.38;
      animation: auroraRotate 9s linear infinite;
      transition: all 0.45s cubic-bezier(0.22, 1, 0.36, 1);
      pointer-events: none;
    }

    .gemini-aurora-inner {
      position: absolute;
      inset: 52px;
      border-radius: 50%;
      background: radial-gradient(circle at 35% 30%, rgba(79, 172, 254, 0.8), rgba(155, 114, 203, 0.65), rgba(217, 101, 112, 0.4), transparent 72%);
      filter: blur(20px);
      opacity: 0.55;
      animation: auroraMorph 5s ease-in-out infinite alternate;
      transition: all 0.4s ease;
      pointer-events: none;
    }

    .stage-container.listening .gemini-aurora {
      opacity: 0.92;
      inset: 6px;
      filter: blur(38px);
      animation-duration: 3s;
    }
    .stage-container.thinking .gemini-aurora {
      opacity: 0.95;
      background: conic-gradient(from 0deg, #a855f7, #38bdf8, #ec4899, #a855f7);
      animation-duration: 1.4s;
    }
    .stage-container.speaking .gemini-aurora {
      opacity: 0.98;
      inset: 2px;
      background: conic-gradient(from 0deg, #00f2fe, #4facfe, #9b72cb, #d96570, #00f2fe);
      filter: blur(42px);
      animation-duration: 2.2s;
    }

    @keyframes auroraRotate {
      0% { transform: rotate(0deg) scale(1); }
      50% { transform: rotate(180deg) scale(1.08); }
      100% { transform: rotate(360deg) scale(1); }
    }
    @keyframes auroraMorph {
      0% { border-radius: 50% 45% 55% 48%; transform: scale(0.96) rotate(-10deg); }
      100% { border-radius: 46% 54% 47% 53%; transform: scale(1.1) rotate(15deg); }
    }

    /* Interactive 3D Alixir Particle Core + Gemini Waveform Canvas */
    #alixirCanvas {
      position: relative;
      z-index: 3;
      width: 300px;
      height: 300px;
      border-radius: 50%;
    }

    /* Center subtle glass core badge */
    .core-badge {
      position: absolute;
      z-index: 4;
      pointer-events: none;
      padding: 6px 14px;
      border-radius: 999px;
      background: rgba(7, 11, 22, 0.55);
      border: 1px solid rgba(255, 255, 255, 0.18);
      backdrop-filter: blur(8px);
      font-size: 11px;
      font-weight: 700;
      letter-spacing: 0.12em;
      text-transform: uppercase;
      color: #e2e8f0;
      box-shadow: 0 4px 20px rgba(0, 0, 0, 0.45);
      transition: all 0.3s ease;
    }
    .stage-container:hover .core-badge {
      border-color: var(--alixir-cyan);
      color: #fff;
      transform: scale(1.06);
    }

    /* Gemini Live Bottom Voice Wave Bars */
    .gemini-wave-bars {
      display: flex;
      align-items: center;
      justify-content: center;
      gap: 6px;
      height: 32px;
      margin-top: -4px;
    }
    .g-bar {
      width: 5px;
      height: 8px;
      border-radius: 999px;
      background: linear-gradient(180deg, var(--gemini-blue), var(--gemini-violet), var(--gemini-coral));
      transition: height 0.12s ease;
      opacity: 0.7;
    }

    .voice-status {
      font-size: 14px;
      font-weight: 600;
      background: linear-gradient(90deg, #60a5fa, #c084fc, #f472b6);
      -webkit-background-clip: text;
      -webkit-text-fill-color: transparent;
      min-height: 20px;
    }

    .live-transcript {
      font-size: 13px;
      color: #cbd5e1;
      background: rgba(9, 13, 24, 0.78);
      border: 1px solid rgba(155, 114, 203, 0.25);
      border-radius: 14px;
      padding: 12px 14px;
      width: 100%;
      min-height: 52px;
      display: flex;
      align-items: center;
      justify-content: center;
      font-style: italic;
      box-shadow: inset 0 0 18px rgba(79, 172, 254, 0.06);
    }

    .pillars {
      width: 100%;
      text-align: left;
      display: flex;
      flex-direction: column;
      gap: 8px;
    }
    .pillars h3 {
      font-size: 10px;
      text-transform: uppercase;
      letter-spacing: 0.1em;
      color: var(--muted);
      margin-bottom: 2px;
    }
    .chip-btn {
      background: rgba(18, 25, 43, 0.72);
      border: 1px solid rgba(148, 163, 184, 0.16);
      color: var(--text);
      padding: 10px 13px;
      border-radius: 12px;
      font-size: 12px;
      text-align: left;
      cursor: pointer;
      transition: all 0.2s;
    }
    .chip-btn:hover {
      border-color: var(--gemini-blue);
      background: rgba(79, 172, 254, 0.12);
      transform: translateX(3px);
    }
    .chip-btn strong {
      background: linear-gradient(90deg, var(--gemini-blue), var(--gemini-violet));
      -webkit-background-clip: text;
      -webkit-text-fill-color: transparent;
      display: block;
      margin-bottom: 2px;
    }

    /* Right Column: Conversation & Telemetry */
    .chat-panel {
      height: calc(100vh - 125px);
      min-height: 560px;
    }
    .chat-header {
      display: flex;
      justify-content: space-between;
      align-items: center;
      padding-bottom: 14px;
      border-bottom: 1px solid var(--border);
      margin-bottom: 14px;
    }
    .chat-header h2 {
      font-size: 16px;
      font-weight: 600;
    }
    .tts-toggle {
      display: flex;
      align-items: center;
      gap: 6px;
      font-size: 12px;
      color: var(--muted);
      cursor: pointer;
    }
    .messages {
      flex: 1;
      overflow-y: auto;
      display: flex;
      flex-direction: column;
      gap: 14px;
      padding-right: 6px;
    }
    .msg {
      padding: 14px 16px;
      border-radius: 16px;
      max-width: 88%;
      line-height: 1.55;
      font-size: 14px;
    }
    .msg.user {
      align-self: flex-end;
      background: linear-gradient(135deg, #2563eb, #7c3aed);
      color: #fff;
      border-bottom-right-radius: 4px;
      box-shadow: 0 6px 20px rgba(99, 102, 241, 0.25);
    }
    .msg.agent {
      align-self: flex-start;
      background: rgba(20, 27, 45, 0.88);
      border: 1px solid var(--border);
      border-bottom-left-radius: 4px;
    }
    .tool-card {
      margin-top: 10px;
      background: rgba(5, 7, 14, 0.82);
      border: 1px solid rgba(155, 114, 203, 0.4);
      border-radius: 12px;
      padding: 10px 12px;
      font-family: monospace;
      font-size: 12px;
    }
    .tool-card-title {
      color: #c084fc;
      font-weight: 700;
      margin-bottom: 6px;
      display: flex;
      align-items: center;
      gap: 6px;
    }
    .tool-card pre {
      white-space: pre-wrap;
      word-break: break-all;
      color: #cbd5e1;
      max-height: 180px;
      overflow-y: auto;
    }

    .input-row {
      display: flex;
      gap: 10px;
      margin-top: 14px;
      padding-top: 14px;
      border-top: 1px solid var(--border);
    }
    .input-row input {
      flex: 1;
      background: rgba(12, 17, 30, 0.9);
      border: 1px solid var(--border);
      color: var(--text);
      padding: 13px 16px;
      border-radius: 14px;
      font-size: 14px;
      outline: none;
    }
    .input-row input:focus {
      border-color: var(--gemini-blue);
    }
    .btn-send {
      background: linear-gradient(135deg, var(--gemini-blue), var(--gemini-violet));
      color: #fff;
      border: none;
      padding: 0 24px;
      border-radius: 14px;
      font-weight: 600;
      cursor: pointer;
    }
  </style>
</head>
<body>
  <header>
    <div class="brand">
      <svg width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" style="color: #f8fafc;">
        <path d="M12 2L2 7l10 5 10-5-10-5z"></path>
        <path d="M2 17l10 5 10-5"></path>
        <path d="M2 12l10 5 10-5"></path>
      </svg>
      <div>
        <h1>iWallet</h1>
        <span>Secure Wallet Infrastructure for AI Agents</span>
      </div>
    </div>
    <div style="display:flex; align-items:center; gap:12px;">
      <div class="seal-badge" title="Active On-Chain AgentPolicy Object ID">
        <div class="seal-dot"></div>
        <span>User Seal:</span>
        <span class="seal-id" id="sealIdDisplay">Loading...</span>
      </div>
      <select id="slushAccountSelect" style="display:none; background:#090d18; color:#60a5fa; border:1px solid rgba(79,172,254,0.4); border-radius:999px; padding:7px 12px; font-size:12px; cursor:pointer;" title="Switch Slush Address"></select>
      <button class="btn-seal" id="connectSlushBtn" style="background: linear-gradient(135deg, #00f2fe, #4facfe); color: #050811;">💧 Connect Slush Wallet</button>
      <button class="btn-seal" id="disconnectSlushBtn" style="display:none; background: rgba(239,68,68,0.2); border: 1px solid rgba(239,68,68,0.5); color: #fca5a5;">🔄 Switch Wallet</button>
      <button class="btn-seal" id="authorizeSealBtn">🛡️ Sign 0.5 SUI Seal (Slush)</button>
    </div>
  </header>

  <main>
    <!-- Left Column: Alixir 3D Particle Core + Gemini Live Aurora -->
    <section class="card voice-center">
      <div>
        <h2 style="font-size:17px; margin-bottom:4px;">Alixir AI × Gemini Live</h2>
        <p style="font-size:12px; color:var(--muted);">Tap the neural core to speak to your Sui agent</p>
      </div>

      <div class="stage-container" id="orbWrapper" title="Click to Speak">
        <div class="gemini-aurora"></div>
        <div class="gemini-aurora-inner"></div>
        <canvas id="alixirCanvas" width="600" height="600"></canvas>
        <div class="core-badge" id="coreBadge">🎙️ Tap to Speak</div>
      </div>

      <!-- Gemini Live signature voice bars -->
      <div class="gemini-wave-bars" id="geminiBars">
        <div class="g-bar"></div>
        <div class="g-bar"></div>
        <div class="g-bar"></div>
        <div class="g-bar"></div>
        <div class="g-bar"></div>
        <div class="g-bar"></div>
        <div class="g-bar"></div>
        <div class="g-bar"></div>
        <div class="g-bar"></div>
      </div>

      <div class="voice-status" id="voiceStatus">Ready — Tap the Alixir Core to Speak</div>
      <div class="live-transcript" id="liveTranscript">"Launch a meme coin called DOGE and open the tunnel..."</div>

      <div class="pillars">
        <h3>Voice / 1-Click Agent Commands</h3>
        <button class="chip-btn" onclick="sendPrompt('Launch a meme coin called DOGE named Doge Coin and open the high-frequency tunnel.')">
          <strong>🚀 Pillar 1 & 2: Launch & Open Tunnel</strong>
          "Launch a meme coin called $DOGE and open the tunnel"
        </button>
        <button class="chip-btn" onclick="sendPrompt('Create a new risk policy capping my agent exposure at 10 SUI.')">
          <strong>🛡️ Pillar 3A: Create User Seal Policy</strong>
          "Create a risk policy capping agent exposure at 10 SUI"
        </button>
        <button class="chip-btn" onclick="sendPrompt('What tools do you have and what is my current User Seal policy ID?')">
          <strong>🔍 Inspect Agent Guardrails</strong>
          "What tools do you have and what is my User Seal policy ID?"
        </button>
      </div>
    </section>

    <!-- Right Column: Live Agent Conversation & MCP Tool Execution Log -->
    <section class="card chat-panel">
      <div class="chat-header">
        <h2>Agent Execution Stream (MCP + Sui Testnet)</h2>
        <label class="tts-toggle">
          <input type="checkbox" id="ttsCheckbox" checked />
          🔊 Lady Voice Response (TTS)
        </label>
      </div>

      <div class="messages" id="messagesContainer">
        <div class="msg agent">
          ✨ Welcome to <strong>iWallet AI</strong>. My neural core is linked to your Sui Launchpad MCP Server.<br/><br/>
          Tap the <strong>Alixir 3D Core</strong> on the left to speak your command, or click <strong>⚡ Authorize 10 SUI Seal</strong> above to mint your on-chain <code>AgentPolicy</code> guardrail.
        </div>
      </div>

      <form class="input-row" id="chatForm">
        <input type="text" id="chatInput" placeholder="Tap the Alixir orb to speak or type a command..." autocomplete="off" />
        <button type="submit" class="btn-send">Send</button>
      </form>
    </section>
  </main>

  <script>
    const orbWrapper = document.getElementById('orbWrapper');
    const coreBadge = document.getElementById('coreBadge');
    const voiceStatus = document.getElementById('voiceStatus');
    const liveTranscript = document.getElementById('liveTranscript');
    const messagesContainer = document.getElementById('messagesContainer');
    const chatForm = document.getElementById('chatForm');
    const chatInput = document.getElementById('chatInput');
    const sealIdDisplay = document.getElementById('sealIdDisplay');
    const slushAccountSelect = document.getElementById('slushAccountSelect');
    const connectSlushBtn = document.getElementById('connectSlushBtn');
    const disconnectSlushBtn = document.getElementById('disconnectSlushBtn');
    const authorizeSealBtn = document.getElementById('authorizeSealBtn');
    const ttsCheckbox = document.getElementById('ttsCheckbox');
    const geminiBars = Array.from(document.querySelectorAll('.g-bar'));

    let serverStatus = null;
    let connectedSlushWallet = null;
    let connectedSlushAccount = null;
    let connectedSlushAccounts = [];

    // =====================================================
    // ALIXIR 3D PARTICLE SPHERE + GEMINI LIVE WAVE ENGINE
    // =====================================================
    const canvas = document.getElementById('alixirCanvas');
    const ctx = canvas.getContext('2d');
    const W = canvas.width;
    const H = canvas.height;
    const CX = W / 2;
    const CY = H / 2;

    // Agent visual state: 'idle' | 'listening' | 'thinking' | 'speaking'
    let aiState = 'idle';
    let micVolume = 0;
    let audioCtx = null;
    let analyser = null;
    let micDataArray = null;

    // Generate Fibonacci 3D sphere points for the Alixir neural particle globe
    const NUM_PARTICLES = 260;
    const particles = [];
    const goldenAngle = Math.PI * (3 - Math.sqrt(5));
    for (let i = 0; i < NUM_PARTICLES; i++) {
      const y = 1 - (i / (NUM_PARTICLES - 1)) * 2;
      const radius = Math.sqrt(1 - y * y);
      const theta = goldenAngle * i;
      particles.push({
        bx: Math.cos(theta) * radius,
        by: y,
        bz: Math.sin(theta) * radius,
        phase: Math.random() * Math.PI * 2,
      });
    }

    async function initMicVisualizer() {
      if (analyser) return;
      try {
        const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
        audioCtx = new (window.AudioContext || window.webkitAudioContext)();
        const source = audioCtx.createMediaStreamSource(stream);
        analyser = audioCtx.createAnalyser();
        analyser.fftSize = 128;
        source.connect(analyser);
        micDataArray = new Uint8Array(analyser.frequencyBinCount);
      } catch (e) {
        // Fallback to simulated reactive amplitude if getUserMedia is busy
      }
    }

    function setAiState(state) {
      aiState = state;
      orbWrapper.classList.remove('listening', 'thinking', 'speaking');
      if (state !== 'idle') orbWrapper.classList.add(state);

      if (state === 'idle') {
        coreBadge.textContent = '🎙️ Tap to Speak';
      } else if (state === 'listening') {
        coreBadge.textContent = '🔴 Listening...';
      } else if (state === 'thinking') {
        coreBadge.textContent = '⚡ Processing...';
      } else if (state === 'speaking') {
        coreBadge.textContent = '✦ AI Speaking';
      }
    }

    let t = 0;
    function renderAlixirAndGemini() {
      t += 0.022;
      ctx.clearRect(0, 0, W, H);

      // Compute reactive audio energy
      let energy = 0.08;
      if (aiState === 'listening') {
        if (analyser && micDataArray) {
          analyser.getByteFrequencyData(micDataArray);
          let sum = 0;
          for (let i = 0; i < micDataArray.length; i++) sum += micDataArray[i];
          energy = 0.25 + (sum / (micDataArray.length * 255)) * 1.45;
        } else {
          energy = 0.45 + Math.sin(t * 6) * 0.25 + Math.cos(t * 9) * 0.15;
        }
      } else if (aiState === 'speaking') {
        energy = 0.55 + Math.sin(t * 7) * 0.28 + Math.sin(t * 13) * 0.2;
      } else if (aiState === 'thinking') {
        energy = 0.4 + Math.sin(t * 10) * 0.2;
      } else {
        energy = 0.1 + Math.sin(t * 2) * 0.04;
      }

      // Update Gemini Live bottom wave bars
      for (let i = 0; i < geminiBars.length; i++) {
        const wave = Math.abs(Math.sin(t * 4 + i * 0.65));
        const barH = aiState === 'idle' ? 6 + wave * 6 : 8 + wave * energy * 28;
        geminiBars[i].style.height = Math.min(34, barH) + 'px';
        geminiBars[i].style.opacity = aiState === 'idle' ? '0.45' : '0.98';
      }

      // 1. Draw Gemini Live fluid outer ribbons
      for (let r = 0; r < 3; r++) {
        ctx.beginPath();
        const baseRad = 185 + r * 14;
        for (let a = 0; a <= Math.PI * 2 + 0.05; a += 0.06) {
          const deform =
            Math.sin(a * 3 + t * (2 + r * 0.6)) * (10 + energy * 34) +
            Math.cos(a * 5 - t * 3) * (6 + energy * 22);
          const rad = baseRad + deform;
          const x = CX + Math.cos(a) * rad;
          const y = CY + Math.sin(a) * rad;
          if (a === 0) ctx.moveTo(x, y);
          else ctx.lineTo(x, y);
        }
        ctx.closePath();
        const grad = ctx.createLinearGradient(0, 0, W, H);
        if (r === 0) {
          grad.addColorStop(0, 'rgba(79, 172, 254, 0.45)');
          grad.addColorStop(0.5, 'rgba(155, 114, 203, 0.45)');
          grad.addColorStop(1, 'rgba(217, 101, 112, 0.45)');
        } else if (r === 1) {
          grad.addColorStop(0, 'rgba(0, 242, 254, 0.32)');
          grad.addColorStop(1, 'rgba(155, 114, 203, 0.32)');
        } else {
          grad.addColorStop(0, 'rgba(217, 101, 112, 0.24)');
          grad.addColorStop(1, 'rgba(79, 172, 254, 0.24)');
        }
        ctx.strokeStyle = grad;
        ctx.lineWidth = 2.6 - r * 0.5;
        ctx.stroke();
      }

      // 2. Draw Alixir 3D Morphing Particle Sphere
      const rotY = t * (aiState === 'thinking' ? 1.8 : 0.7);
      const rotX = Math.sin(t * 0.5) * 0.4;
      const cosY = Math.cos(rotY);
      const sinY = Math.sin(rotY);
      const cosX = Math.cos(rotX);
      const sinX = Math.sin(rotX);

      const sphereRadius = 148 + energy * 26;
      const projected = [];

      for (let i = 0; i < particles.length; i++) {
        const p = particles[i];
        // Organic Alixir surface displacement
        const waveDisp =
          1 +
          Math.sin(p.bx * 4 + t * 3 + p.phase) * (0.06 + energy * 0.22) +
          Math.cos(p.by * 4 - t * 2.5) * (0.05 + energy * 0.18);

        const vx = p.bx * sphereRadius * waveDisp;
        const vy = p.by * sphereRadius * waveDisp;
        const vz = p.bz * sphereRadius * waveDisp;

        // Rotate Y then X
        const x1 = vx * cosY - vz * sinY;
        const z1 = vz * cosY + vx * sinY;
        const y2 = vy * cosX - z1 * sinX;
        const z2 = z1 * cosX + vy * sinX;

        const fov = 420 / (420 + z2);
        const sx = CX + x1 * fov;
        const sy = CY + y2 * fov;

        projected.push({ sx, sy, z2, fov, idx: i });
      }

      // Sort back-to-front for true 3D depth
      projected.sort((a, b) => b.z2 - a.z2);

      // Subtle neural constellation lines between nearby front particles
      ctx.lineWidth = 0.8;
      for (let i = 0; i < projected.length; i += 3) {
        const p1 = projected[i];
        if (p1.z2 > 30) continue;
        for (let j = i + 1; j < Math.min(projected.length, i + 10); j++) {
          const p2 = projected[j];
          const dx = p1.sx - p2.sx;
          const dy = p1.sy - p2.sy;
          const distSq = dx * dx + dy * dy;
          if (distSq < 1500) {
            ctx.strokeStyle = 'rgba(125, 211, 252, ' + (1 - distSq / 1500) * 0.22 + ')';
            ctx.beginPath();
            ctx.moveTo(p1.sx, p1.sy);
            ctx.lineTo(p2.sx, p2.sy);
            ctx.stroke();
          }
        }
      }

      // Render glowing Alixir particles with Gemini color palette
      for (let i = 0; i < projected.length; i++) {
        const pt = projected[i];
        const alpha = Math.max(0.15, Math.min(1, (200 - pt.z2) / 340));
        const size = Math.max(1.2, (2.8 + energy * 2.2) * pt.fov);

        let color;
        if (aiState === 'listening') {
          color = pt.idx % 2 === 0 ? \`rgba(79, 172, 254, \${alpha})\` : \`rgba(217, 101, 112, \${alpha})\`;
        } else if (aiState === 'speaking') {
          color = pt.idx % 3 === 0
            ? \`rgba(0, 242, 254, \${alpha})\`
            : pt.idx % 3 === 1
            ? \`rgba(155, 114, 203, \${alpha})\`
            : \`rgba(217, 101, 112, \${alpha})\`;
        } else if (aiState === 'thinking') {
          color = pt.idx % 2 === 0 ? \`rgba(192, 132, 252, \${alpha})\` : \`rgba(56, 189, 248, \${alpha})\`;
        } else {
          color = pt.idx % 2 === 0 ? \`rgba(125, 211, 252, \${alpha})\` : \`rgba(167, 139, 250, \${alpha})\`;
        }

        ctx.beginPath();
        ctx.arc(pt.sx, pt.sy, size, 0, Math.PI * 2);
        ctx.fillStyle = color;
        ctx.fill();
      }

      requestAnimationFrame(renderAlixirAndGemini);
    }
    requestAnimationFrame(renderAlixirAndGemini);

    function shortId(id) {
      if (!id || id.length < 14) return id;
      return id.slice(0, 8) + '...' + id.slice(-6);
    }

    async function loadStatus() {
      try {
        const res = await fetch('/api/status');
        const data = await res.json();
        serverStatus = data;
        if (data.policyObjectId) {
          sealIdDisplay.textContent = shortId(data.policyObjectId);
          sealIdDisplay.title = data.policyObjectId;
        } else {
          sealIdDisplay.textContent = 'Not Signed (Connect Slush)';
          sealIdDisplay.title = 'Connect Slush Wallet and sign the User Seal first';
        }
      } catch (e) {
        console.error(e);
      }
    }
    loadStatus();

    // =====================================================
    // OFFICIAL SLUSH WALLET (@mysten/slush-wallet) & WALLET STANDARD
    // =====================================================
    const registeredWallets = [];
    window.addEventListener('wallet-standard:register-wallet', (event) => {
      if (event.detail && typeof event.detail.register === 'function') {
        event.detail.register({
          register: (...wallets) => {
            for (const w of wallets) {
              if (!registeredWallets.some((existing) => existing.name === w.name)) {
                registeredWallets.push(w);
              }
            }
          }
        });
      }
    });
    window.dispatchEvent(new CustomEvent('wallet-standard:app-ready', {
      detail: {
        register: (...wallets) => {
          for (const w of wallets) {
            if (!registeredWallets.some((existing) => existing.name === w.name)) {
              registeredWallets.push(w);
            }
          }
        }
      }
    }));

    // Register official Mysten Slush Web Wallet (https://my.slush.app) so Slush ALWAYS works
    // whether the user has the Slush extension installed OR uses the Slush web app popup.
    let slushWebReady = false;
    async function ensureSlushRegistered() {
      if (slushWebReady) return;
      try {
        const { registerSlushWallet } = await import('https://esm.sh/@mysten/slush-wallet@0.1.3');
        if (typeof registerSlushWallet === 'function') {
          await registerSlushWallet('iWallet AI Voice Studio');
          slushWebReady = true;
        }
      } catch (e) {
        console.warn('Could not load @mysten/slush-wallet from CDN:', e);
      }
    }
    ensureSlushRegistered();

    function findSlushWallet() {
      // Strictly find Slush Wallet (Extension or Web Wallet)
      return (
        registeredWallets.find((w) => w.name && w.name.toLowerCase().includes('slush')) ||
        null
      );
    }

    function updateSlushAccountsUi(wallet, accounts) {
      connectedSlushWallet = wallet;
      connectedSlushAccounts = Array.from(accounts || []);
      if (connectedSlushAccounts.length === 0) {
        connectedSlushAccount = null;
        connectSlushBtn.textContent = '💧 Connect Slush Wallet';
        disconnectSlushBtn.style.display = 'none';
        slushAccountSelect.style.display = 'none';
        return;
      }
      // If current account is no longer in list, default to the first one
      if (
        !connectedSlushAccount ||
        !connectedSlushAccounts.some((a) => a.address === connectedSlushAccount.address)
      ) {
        connectedSlushAccount = connectedSlushAccounts[0];
      }
      connectSlushBtn.textContent = '💧 Slush: ' + shortId(connectedSlushAccount.address);
      disconnectSlushBtn.style.display = 'inline-block';

      if (connectedSlushAccounts.length > 1) {
        slushAccountSelect.innerHTML = '';
        for (const acc of connectedSlushAccounts) {
          const opt = document.createElement('option');
          opt.value = acc.address;
          opt.textContent = shortId(acc.address);
          if (acc.address === connectedSlushAccount.address) opt.selected = true;
          slushAccountSelect.appendChild(opt);
        }
        slushAccountSelect.style.display = 'inline-block';
      } else {
        slushAccountSelect.style.display = 'none';
      }
    }

    slushAccountSelect.addEventListener('change', (e) => {
      const targetAddr = e.target.value;
      const found = connectedSlushAccounts.find((a) => a.address === targetAddr);
      if (found) {
        connectedSlushAccount = found;
        connectSlushBtn.textContent = '💧 Slush: ' + shortId(connectedSlushAccount.address);
        appendMessage('agent', '🔄 Switched active Slush address to: ' + connectedSlushAccount.address);
      }
    });

    disconnectSlushBtn.addEventListener('click', async () => {
      try {
        if (connectedSlushWallet && connectedSlushWallet.features['standard:disconnect']) {
          await connectedSlushWallet.features['standard:disconnect'].disconnect();
        }
      } catch (e) {
        console.warn('Disconnect error:', e);
      }
      updateSlushAccountsUi(null, []);
      appendMessage('agent', '🔌 Disconnected from Slush Wallet. Click "💧 Connect Slush Wallet" to select and connect another address.');
    });

    connectSlushBtn.addEventListener('click', async () => {
      connectSlushBtn.disabled = true;
      connectSlushBtn.textContent = '💧 Connecting Slush...';
      try {
        await ensureSlushRegistered();
        const wallet = findSlushWallet();
        if (!wallet) {
          throw new Error('Slush Wallet provider could not be initialized. Check your internet connection or Slush extension.');
        }

        // If already connected, disconnect first so Slush prompts for account selection again
        if (connectedSlushWallet && wallet.features['standard:disconnect']) {
          try {
            await wallet.features['standard:disconnect'].disconnect();
          } catch {}
        }

        const connectFeature = wallet.features['standard:connect'];
        if (!connectFeature) {
          throw new Error('Slush Wallet does not expose standard:connect');
        }
        const { accounts } = await connectFeature.connect();
        if (!accounts || accounts.length === 0) {
          throw new Error('No Sui account authorized in Slush Wallet');
        }

        // Listen for account switches directly inside the Slush Wallet extension
        if (wallet.features['standard:events']) {
          wallet.features['standard:events'].on('change', ({ accounts: newAccounts }) => {
            if (newAccounts) {
              updateSlushAccountsUi(wallet, newAccounts);
            }
          });
        }

        updateSlushAccountsUi(wallet, accounts);
        appendMessage(
          'agent',
          '💧 Connected to Slush Wallet (' + connectedSlushAccount.address + '). Now click "🛡️ Sign 10 SUI Seal (Slush)" to mint your on-chain AgentPolicy!'
        );
      } catch (err) {
        connectSlushBtn.textContent = '💧 Connect Slush Wallet';
        appendMessage('agent', '⚠️ Slush Wallet connection error: ' + err.message);
      } finally {
        connectSlushBtn.disabled = false;
      }
    });

    authorizeSealBtn.addEventListener('click', async () => {
      if (!connectedSlushWallet || !connectedSlushAccount) {
        await ensureSlushRegistered();
        const wallet = findSlushWallet();
        if (!wallet) {
          appendMessage('agent', '⚠️ Please click "💧 Connect Slush Wallet" first.');
          return;
        }
        try {
          const { accounts } = await wallet.features['standard:connect'].connect();
          if (accounts && accounts.length > 0) {
            connectedSlushWallet = wallet;
            connectedSlushAccount = accounts[0];
            connectSlushBtn.textContent = '💧 Slush: ' + shortId(connectedSlushAccount.address);
          } else {
            return;
          }
        } catch (err) {
          appendMessage('agent', '⚠️ Slush connection cancelled: ' + err.message);
          return;
        }
      }

      authorizeSealBtn.disabled = true;
      authorizeSealBtn.textContent = '⏳ Approve in Slush...';
      try {
        if (!serverStatus) await loadStatus();

        // Import @mysten/sui/transactions in the browser to construct the real on-chain PTB for Slush
        const { Transaction } = await import('https://esm.sh/@mysten/sui@1.24.0/transactions');
        const tx = new Transaction();
        tx.setSender(connectedSlushAccount.address);
        const maxExposureMist = 500_000_000n; // 0.5 SUI

        const [policy] = tx.moveCall({
          target: serverStatus.launchpadPackageId + '::agent_policy::create_risk_policy',
          arguments: [
            tx.pure.vector('u8', serverStatus.agentPubKeyBytes),
            tx.pure.u64(maxExposureMist),
          ],
        });

        // Share the AgentPolicy object on-chain (0x2::transfer::public_share_object)
        // AND fund the agent with 0.15 SUI from Slush so it can open tunnels on low-balance Testnet wallets!
        tx.moveCall({
          target: '0x2::transfer::public_share_object',
          typeArguments: [serverStatus.launchpadPackageId + '::agent_policy::AgentPolicy'],
          arguments: [policy],
        });
        const [agentFundingCoin] = tx.splitCoins(tx.gas, [tx.pure.u64(150_000_000n)]);
        tx.transferObjects([agentFundingCoin], tx.pure.address(serverStatus.agentAddress));

        let txDigest = null;
        const signAndExecV2 = connectedSlushWallet.features['sui:signAndExecuteTransaction'];
        const signAndExecV1 = connectedSlushWallet.features['sui:signAndExecuteTransactionBlock'];

        if (signAndExecV2) {
          const result = await signAndExecV2.signAndExecuteTransaction({
            transaction: tx,
            account: connectedSlushAccount,
            chain: 'sui:testnet',
          });
          txDigest = result.digest;
        } else if (signAndExecV1) {
          const result = await signAndExecV1.signAndExecuteTransactionBlock({
            transactionBlock: tx,
            account: connectedSlushAccount,
            chain: 'sui:testnet',
          });
          txDigest = result.digest;
        } else {
          throw new Error('Slush Wallet does not support sui:signAndExecuteTransaction');
        }

        // Send the real on-chain transaction digest to the backend to extract the created AgentPolicy Object ID
        const res = await fetch('/api/set-seal', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ digest: txDigest }),
        });
        const data = await res.json();
        if (data.ok && data.policyObjectId) {
          sealIdDisplay.textContent = shortId(data.policyObjectId);
          sealIdDisplay.title = data.policyObjectId;
          appendMessage(
            'agent',
            '✅ On-chain User Seal (AgentPolicy) signed in Slush Wallet!\\n' +
              '• Transaction Digest: ' + txDigest + '\\n' +
              '• AgentPolicy Object ID: ' + data.policyObjectId + '\\n' +
              '• Agent Funded: 0.15 SUI + 0.5 SUI Exposure Cap'
          );
        } else {
          appendMessage('agent', '⚠️ Transaction executed (' + txDigest + '), but policy extraction returned: ' + (data.error || 'No policy object found'));
        }
      } catch (err) {
        appendMessage('agent', '⚠️ Error signing Seal in Slush Wallet: ' + err.message);
      } finally {
        authorizeSealBtn.disabled = false;
        authorizeSealBtn.textContent = '🛡️ Sign 0.5 SUI Seal (Slush)';
      }
    });

    function getPreferredFemaleVoice() {
      const voices = window.speechSynthesis.getVoices();
      if (!voices || voices.length === 0) return null;
      const femaleKeywords = [
        'Google UK English Female',
        'Google US English',
        'Samantha',
        'Victoria',
        'Zira',
        'Aria',
        'Jenny',
        'Sonia',
        'Libby',
        'Female',
        'female',
        'woman'
      ];
      for (const keyword of femaleKeywords) {
        const match = voices.find((v) => v.name.includes(keyword) && v.lang.startsWith('en'));
        if (match) return match;
      }
      return voices.find((v) => v.lang.startsWith('en')) || voices[0];
    }

    if ('speechSynthesis' in window) {
      window.speechSynthesis.onvoiceschanged = () => {
        window.speechSynthesis.getVoices();
      };
    }

    function speakBrowserTts(text) {
      if (!ttsCheckbox.checked || !('speechSynthesis' in window)) {
        setAiState('idle');
        return;
      }
      window.speechSynthesis.cancel();
      const clean = text
        .replace(/https?:\/\/\S+/gi, 'on Suiscan')
        .replace(/0x[a-fA-F0-9]{8,}(?:::\w+::\w+)?/g, '')
        .replace(/\b[1-9A-HJ-NP-Za-km-z]{42,45}\b/g, '')
        .replace(/[*_\`#[\\]()]/g, '')
        .replace(/\s{2,}/g, ' ')
        .trim();
      if (!clean) {
        setAiState('idle');
        return;
      }
      const utter = new SpeechSynthesisUtterance(clean);
      const femaleVoice = getPreferredFemaleVoice();
      if (femaleVoice) {
        utter.voice = femaleVoice;
      }
      utter.rate = 1.02;
      utter.pitch = 1.05;
      utter.onstart = () => setAiState('speaking');
      utter.onend = () => setAiState('idle');
      utter.onerror = () => setAiState('idle');
      window.speechSynthesis.speak(utter);
    }

    function appendMessage(role, text, steps = [], receipts = []) {
      const div = document.createElement('div');
      div.className = 'msg ' + role;
      div.innerText = text;

      if (receipts && receipts.length > 0) {
        for (const r of receipts) {
          const card = document.createElement('div');
          card.className = 'tool-card';
          card.style.borderColor = 'rgba(16, 185, 129, 0.45)';
          card.style.background = 'rgba(6, 14, 24, 0.92)';
          card.style.padding = '14px';

          const stepsHtml = (r.summarySteps || [])
            .map((s) => '<div style="margin:3px 0; color:#cbd5e1; font-size:12px;">✓ ' + s + '</div>')
            .join('');

          const metricsHtml = (r.metrics || [])
            .map(
              (m) =>
                '<div style="background:rgba(255,255,255,0.04); padding:6px 10px; border-radius:8px; border:1px solid rgba(255,255,255,0.08);">' +
                '<div style="font-size:10px; color:#94a3b8;">' + m.label + '</div>' +
                '<div style="font-size:12px; font-weight:700; color:#f8fafc;">' + m.value + '</div>' +
                '</div>'
            )
            .join('');

          const txsHtml = (r.transactions || [])
            .map(
              (tx) =>
                '<div style="display:flex; justify-content:space-between; align-items:center; padding:6px 8px; background:rgba(56,189,248,0.08); border-radius:8px; margin-top:5px;">' +
                '<span style="color:#93c5fd; font-weight:600;">' + tx.label + ': <code style="color:#e2e8f0;">' + tx.digest + '</code></span>' +
                '<a href="' + tx.suiscanUrl + '" target="_blank" rel="noreferrer" style="color:#38bdf8; text-decoration:underline; margin-left:8px;">Suiscan ↗</a>' +
                '</div>'
            )
            .join('');

          const objsHtml = (r.objects || [])
            .map(
              (o) =>
                '<div style="display:flex; justify-content:space-between; align-items:center; padding:4px 0; border-bottom:1px dashed rgba(255,255,255,0.06);">' +
                '<span style="color:#94a3b8;">' + o.label + ':</span>' +
                (o.suiscanUrl
                  ? '<a href="' + o.suiscanUrl + '" target="_blank" rel="noreferrer" style="color:#c084fc; text-decoration:underline;" title="' + o.id + '">' + shortId(o.id) + ' ↗</a>'
                  : '<span style="color:#cbd5e1;" title="' + o.id + '">' + shortId(o.id) + '</span>') +
                '</div>'
            )
            .join('');

          card.innerHTML =
            '<div class="tool-card-title" style="color:#34d399; justify-content:space-between;">' +
            '<span>🧾 ' + r.title + '</span>' +
            '<span style="font-size:10px; background:rgba(16,185,129,0.18); color:#6ee7b7; padding:2px 8px; border-radius:999px;">' + r.status + '</span>' +
            '</div>' +
            '<div style="font-size:11px; color:#94a3b8; margin-bottom:8px;">' + r.subtitle + '</div>' +
            (metricsHtml ? '<div style="display:grid; grid-template-columns:repeat(auto-fit,minmax(110px,1fr)); gap:6px; margin-bottom:10px;">' + metricsHtml + '</div>' : '') +
            (stepsHtml ? '<div style="margin-bottom:10px; padding:8px 10px; background:rgba(255,255,255,0.02); border-radius:8px;">' + stepsHtml + '</div>' : '') +
            (txsHtml ? '<div style="margin-bottom:8px;">' + txsHtml + '</div>' : '') +
            (objsHtml ? '<div style="margin-top:6px;">' + objsHtml + '</div>' : '');

          div.appendChild(card);
        }
      } else if (steps && steps.length > 0) {
        for (const step of steps) {
          const card = document.createElement('div');
          card.className = 'tool-card';
          card.innerHTML =
            '<div class="tool-card-title">⚙️ MCP Tool Executed: ' + step.tool + '</div>' +
            '<pre>Args: ' + JSON.stringify(step.args, null, 2) + '\\n\\nResult: ' + step.result + '</pre>';
          div.appendChild(card);
        }
      }

      messagesContainer.appendChild(div);
      messagesContainer.scrollTop = messagesContainer.scrollHeight;
    }

    async function sendPrompt(text) {
      if (!text || !text.trim()) return;
      appendMessage('user', '🎙️ ' + text);
      setAiState('thinking');
      voiceStatus.textContent = '✦ Gemini Brain Thinking & Executing Sui MCP Tools...';

      try {
        const res = await fetch('/api/chat', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ message: text })
        });
        const data = await res.json();
        if (data.error) {
          appendMessage('agent', '❌ Error: ' + data.error);
          setAiState('idle');
          voiceStatus.textContent = 'Ready — Tap the Alixir Core to Speak';
          return;
        }
        if (data.policyId) {
          sealIdDisplay.textContent = shortId(data.policyId);
          sealIdDisplay.title = data.policyId;
        }
        appendMessage('agent', data.reply, data.steps || [], data.receipts || []);
        voiceStatus.textContent = '✦ AI Responding...';
        speakBrowserTts(data.reply);
      } catch (err) {
        appendMessage('agent', '❌ Network Error: ' + err.message);
        setAiState('idle');
        voiceStatus.textContent = 'Ready — Tap the Alixir Core to Speak';
      }
    }

    window.sendPrompt = sendPrompt;

    chatForm.addEventListener('submit', (e) => {
      e.preventDefault();
      const val = chatInput.value.trim();
      if (!val) return;
      chatInput.value = '';
      sendPrompt(val);
    });

    // Web Speech API (SpeechRecognition)
    const SpeechRecognition = window.SpeechRecognition || window.webkitSpeechRecognition;
    let recognition = null;
    let isListening = false;

    if (SpeechRecognition) {
      recognition = new SpeechRecognition();
      recognition.lang = 'en-US';
      recognition.interimResults = true;
      recognition.continuous = false;

      recognition.onstart = () => {
        isListening = true;
        setAiState('listening');
        voiceStatus.textContent = '🔴 Listening... Speak your command now';
        liveTranscript.textContent = '...';
      };

      recognition.onresult = (event) => {
        let interim = '';
        let finalTranscript = '';
        for (let i = event.resultIndex; i < event.results.length; i++) {
          const transcript = event.results[i][0].transcript;
          if (event.results[i].isFinal) {
            finalTranscript += transcript;
          } else {
            interim += transcript;
          }
        }
        liveTranscript.textContent = '"' + (finalTranscript || interim) + '"';
        if (finalTranscript) {
          sendPrompt(finalTranscript.trim());
        }
      };

      recognition.onerror = (event) => {
        console.warn('Speech recognition error:', event.error);
        voiceStatus.textContent = 'Mic error (' + event.error + ') — Tap Core to retry';
        setAiState('idle');
        isListening = false;
      };

      recognition.onend = () => {
        if (aiState === 'listening') setAiState('idle');
        isListening = false;
      };
    } else {
      voiceStatus.textContent = 'Browser Speech API unavailable (Use Chrome/Edge/Brave)';
    }

    orbWrapper.addEventListener('click', () => {
      if (!recognition) {
        alert('Web Speech API is supported in Chrome, Edge, and Brave browsers.');
        return;
      }
      initMicVisualizer();
      if (isListening) {
        recognition.stop();
      } else {
        window.speechSynthesis?.cancel();
        recognition.start();
      }
    });
  </script>
</body>
</html>`;
}
