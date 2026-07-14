"use client";

import { useState, useRef, useLayoutEffect, useEffect } from "react";
import gsap from "gsap";
import { HiArrowDown, HiArrowUp } from "react-icons/hi";
import dynamic from "next/dynamic";

const LottiePlayer = dynamic(
  () => import("@lottiefiles/react-lottie-player").then((mod) => mod.Player),
  { ssr: false }
);

// --- Exact Data from Video ---
// --- Exact Data from User ---
const ITEMS = [
  {
    num: "06",
    title: "Decentralized Memory",
    desc: "Give your AI agents persistent, decentralized memory on-chain using Memwal. State is never lost.",
    bg: "https://images.unsplash.com/photo-1620641788421-7a1c342ea42e?q=80&w=2564&auto=format&fit=crop",
    cutout: "https://walrus.xyz/_astro/wal-home.4YoIDLJ1_1VmpmX.avif",
  },
  {
    num: "05",
    title: "ZK with Groth16",
    desc: "Authenticate seamlessly with Google or Twitch using Zero-Knowledge proofs. No web3 wallets required.",
    bg: "https://images.unsplash.com/photo-1618005182384-a83a8bd57fbe?q=80&w=2564&auto=format&fit=crop",
    cutout: "/images/zk_fingerprint.png",
  },
  {
    num: "04",
    title: "Autonomous Onchain Operation",
    desc: "Empower your AI agents to execute complex, multi-step operations on the blockchain autonomously and securely.",
    bg: "https://images.unsplash.com/photo-1451187580459-43490279c0fa?q=80&w=2564&auto=format&fit=crop",
    cutout: "/images/mascot_transparent.png",
  },
  {
    num: "03",
    title: "Gas Sponsored",
    desc: "Spin up an iWallet with a passkey in seconds. Fully sponsored, no SUI needed to deploy.",
    bg: "https://images.unsplash.com/photo-1614850523459-c2f4c699c52e?q=80&w=2564&auto=format&fit=crop",
    cutout: "/images/sui_logo_real.png",
  },
  {
    num: "02",
    title: "Live Monitoring",
    desc: "Watch your agent execute DeepBook orders in a real-time, transparent WebSocket feed.",
    bg: "https://images.unsplash.com/photo-1551288049-bebda4e38f71?q=80&w=2564&auto=format&fit=crop",
    cutout: "/images/mysten2.png",
  },
  {
    num: "01",
    title: "Policy Control",
    desc: "Set strict granular permissions, spending limits, and expiration timers. You dictate exactly what your agents are allowed to do on-chain.",
    bg: "https://images.unsplash.com/photo-1550684848-fac1c5b4e853?q=80&w=2564&auto=format&fit=crop",
    cutout: "/images/policy_control_transparent.png",
  },
];

export function AwwwardsHero() {
  const [view, setView] = useState<"vertical" | "horizontal">("vertical");
  const [activeIndex, setActiveIndex] = useState(0);

  const cutoutRef = useRef<HTMLDivElement>(null);
  const verticalUIRef = useRef<HTMLDivElement>(null);
  const horizontalUIRef = useRef<HTMLDivElement>(null);
  const textLeftRef = useRef<HTMLDivElement>(null);
  const textRightRef = useRef<HTMLDivElement>(null);

  // Initial setup
  useLayoutEffect(() => {
    gsap.set(horizontalUIRef.current, { autoAlpha: 0, y: 50 });
    gsap.set(textLeftRef.current, { autoAlpha: 0, x: -50 });
  }, []);

  // Sync the text animations when active index changes
  useEffect(() => {
    if (view === "vertical") {
      gsap.fromTo(textRightRef.current, { autoAlpha: 0, y: 10 }, { autoAlpha: 1, y: 0, duration: 0.5 });
    } else {
      gsap.fromTo(textLeftRef.current, { autoAlpha: 0, y: 10 }, { autoAlpha: 1, y: 0, duration: 0.5 });
    }
  }, [activeIndex, view]);

  const goToHorizontal = (index: number) => {
    setActiveIndex(index);
    setView("horizontal");

    const tl = gsap.timeline();

    // Fade out vertical UI
    tl.to(verticalUIRef.current, { autoAlpha: 0, y: -20, duration: 0.4, ease: "power2.inOut" });

    // Expand the cutout to full screen
    tl.to(
      cutoutRef.current,
      {
        width: "100vw",
        height: "100vh",
        borderRadius: "0px",
        duration: 1.2,
        ease: "power4.inOut",
      },
      "-=0.2"
    );

    // Fade in horizontal UI and left text
    tl.to(textLeftRef.current, { autoAlpha: 1, x: 0, duration: 0.8, ease: "power3.out" }, "-=0.6");
    tl.to(horizontalUIRef.current, { autoAlpha: 1, y: 0, duration: 0.8, ease: "power3.out" }, "-=0.8");
  };

  const goToVertical = (index: number) => {
    setActiveIndex(index);
    setView("vertical");

    const tl = gsap.timeline();

    // Fade out horizontal UI
    tl.to(horizontalUIRef.current, { autoAlpha: 0, y: 20, duration: 0.4, ease: "power2.inOut" });
    tl.to(textLeftRef.current, { autoAlpha: 0, x: -50, duration: 0.4, ease: "power2.inOut" }, "-=0.4");

    // Shrink the cutout back to phone size
    tl.to(
      cutoutRef.current,
      {
        width: "320px",
        height: "560px",
        borderRadius: "24px",
        duration: 1.2,
        ease: "power4.inOut",
      },
      "-=0.2"
    );

    // Fade in vertical UI
    tl.to(verticalUIRef.current, { autoAlpha: 1, y: 0, duration: 0.8, ease: "power3.out" }, "-=0.6");
  };

  return (
    <section className="relative w-full h-screen overflow-hidden bg-[#050505] text-white font-sans">
      {/* --- 1. Main Background Layer --- */}
      <div className="absolute inset-0">
        {ITEMS.map((item, i) => (
          <img
            key={`vbg-${i}`}
            src={item.bg}
            alt=""
            className={`absolute inset-0 w-full h-full object-cover transition-opacity duration-[1.5s] ease-in-out ${
              view === "vertical" && activeIndex === i ? "opacity-60" : "opacity-0"
            }`}
          />
        ))}
      </div>

      {/* --- 2. Central Cutout Container --- */}
      <div
        ref={cutoutRef}
        className="absolute top-1/2 left-1/2 -translate-x-1/2 -translate-y-1/2 overflow-hidden shadow-[0_0_100px_rgba(0,0,0,0.5)] z-10 w-[320px] h-[560px] md:w-[380px] md:h-[680px] rounded-3xl border border-white/10"
        style={{ width: "380px", height: "680px" }} // Default size matched to MD breakpoint above
      >
        {ITEMS.map((item, i) => {
          const isLottie = item.cutout.endsWith(".json");
          const opacityClass = view === "vertical" && activeIndex === i ? "opacity-100" : "opacity-0 pointer-events-none";
          
          return isLottie ? (
            <div key={`vcut-${i}`} className={`absolute inset-0 w-full h-full transition-opacity duration-[1.5s] ease-in-out ${opacityClass}`}>
              <LottiePlayer src={item.cutout} autoplay loop style={{ width: '100%', height: '100%', objectFit: 'contain' }} />
            </div>
          ) : (
            <img
              key={`vcut-${i}`}
              src={item.cutout}
              alt=""
              className={`absolute inset-0 w-full h-full object-contain transition-opacity duration-[1.5s] ease-in-out ${opacityClass}`}
            />
          );
        })}

        {/* Background Images (Visible in Horizontal View) */}
        {ITEMS.map((item, i) => (
          <img
            key={`hbg-${i}`}
            src={item.bg}
            alt=""
            className={`absolute inset-0 w-full h-full object-cover transition-opacity duration-[1.5s] ease-in-out ${
              view === "horizontal" && activeIndex === i ? "opacity-80" : "opacity-0"
            }`}
          />
        ))}
        
        {/* Dark overlay for text readability in horizontal view */}
        <div className={`absolute inset-0 bg-black/30 transition-opacity duration-[1.5s] ${view === "horizontal" ? "opacity-100" : "opacity-0"}`} />
      </div>

      {/* --- 3. UI Layer --- */}
      <div ref={verticalUIRef} className="absolute inset-0 pointer-events-none z-20">
        


        {/* Top Right Text */}
        <div className="absolute top-[15%] right-8 md:right-24 max-w-[320px] md:max-w-[420px] pointer-events-auto">
          <div ref={textRightRef} className="text-right md:text-left">
            <h1 className="text-2xl md:text-4xl font-bold uppercase leading-[1.2] mb-4 tracking-widest text-white drop-shadow-lg font-[family-name:var(--font-syncopate)]">
              COMPLETE CONTROL.<br/>ZERO TRUST REQUIRED.
            </h1>
            <p className="text-sm md:text-base text-white/60 font-light leading-relaxed drop-shadow-md mb-6">
              We engineered the ultimate smart contract infrastructure for autonomous agents. They get the power to execute, signing transactions securely using only ZK proofs.
            </p>
            <div className="bg-black/40 backdrop-blur-md border border-white/10 p-5 rounded-xl text-left shadow-2xl">
              <h3 className="text-[#a3ff12] font-bold text-lg mb-2 uppercase tracking-wide font-[family-name:var(--font-syncopate)]">{ITEMS[activeIndex].title}</h3>
              <p className="text-white/80 text-sm">{ITEMS[activeIndex].desc}</p>
            </div>
          </div>
        </div>

        {/* Bottom Right List */}
        <div className="absolute bottom-[10%] right-8 md:right-24 flex flex-col items-end pointer-events-auto w-[250px]">
          {ITEMS.map((item, i) => {
            const isActive = activeIndex === i;
            return (
              <div
                key={`list-${i}`}
                onMouseEnter={() => setActiveIndex(i)}
                className="flex items-center justify-between w-full cursor-pointer group py-2 relative"
              >
                {/* Active Green Background Block */}
                <div
                  className={`absolute inset-y-1 right-0 w-full rounded-sm transition-all duration-500 ease-out z-[-1] ${
                    isActive ? "bg-[#a3ff12]" : "bg-transparent"
                  }`}
                />
                
                <span
                  className={`text-xs font-mono pl-4 transition-colors duration-300 z-10 ${
                    isActive ? "text-black/50" : "text-white/30 group-hover:text-white/60"
                  }`}
                >
                  {item.num}
                </span>
                
                <div className="flex items-center gap-3 pr-4 z-10">
                  <span
                    className={`text-sm tracking-widest font-medium transition-all duration-300 uppercase ${
                      isActive ? "text-black" : "text-white/60 group-hover:text-white"
                    }`}
                  >
                    {item.title}
                  </span>
                  
                  {/* Dropdown arrow on active */}
                  <div className={`w-5 h-5 flex items-center justify-center transition-opacity duration-300 ${isActive ? "opacity-100" : "opacity-0"}`}>
                    {isActive && (
                      <div
                        onClick={() => goToHorizontal(i)}
                        className="bg-black text-[#a3ff12] w-full h-full flex items-center justify-center rounded-sm hover:bg-white hover:text-black transition-colors"
                      >
                        <HiArrowDown className="w-3 h-3" />
                      </div>
                    )}
                  </div>
                </div>
              </div>
            );
          })}
        </div>
      </div>

      {/* --- 4. Horizontal View UI --- */}
      <div ref={textLeftRef} className="absolute top-[40%] -translate-y-1/2 left-8 md:left-24 max-w-[500px] md:max-w-[600px] pointer-events-auto z-20">
        <h1 className="text-3xl md:text-[3rem] font-bold uppercase leading-[1.2] tracking-widest mb-6 drop-shadow-2xl font-[family-name:var(--font-syncopate)]">
          COMPLETE CONTROL.<br/>ZERO TRUST REQUIRED.
        </h1>
        <p className="text-base md:text-xl text-white/80 font-light leading-relaxed drop-shadow-md mb-8">
          We engineered the ultimate smart contract infrastructure for autonomous agents. They get the power to execute, signing transactions securely using only ZK proofs.
        </p>
        <div className="bg-black/40 backdrop-blur-md border border-white/10 p-5 rounded-xl shadow-2xl inline-block max-w-[450px]">
          <h3 className="text-[#a3ff12] font-bold text-lg mb-2 uppercase tracking-wide font-[family-name:var(--font-syncopate)]">{ITEMS[activeIndex].title}</h3>
          <p className="text-white/80 text-sm md:text-base">{ITEMS[activeIndex].desc}</p>
        </div>
      </div>

      <div
        ref={horizontalUIRef}
        className="absolute inset-x-0 bottom-0 pointer-events-none z-20 h-[30%]"
      >
        {/* Bottom Horizontal Carousel */}
        <div className="absolute bottom-12 left-8 md:left-24 flex items-end gap-2 pointer-events-auto w-full overflow-x-auto pb-4 pr-8 scrollbar-hide">
          {ITEMS.slice().reverse().map((item, originalIndex) => {
            const i = ITEMS.length - 1 - originalIndex;
            const isActive = activeIndex === i;
            return (
              <div
                key={`hlist-${i}`}
                onMouseEnter={() => setActiveIndex(i)}
                className="flex flex-col cursor-pointer group min-w-[180px] md:min-w-[240px]"
              >
                {/* Thumbnail Image / Active Block */}
                <div className="relative w-full h-[80px] md:h-[120px] overflow-hidden transition-all duration-500">
                  {item.cutout.endsWith(".json") ? (
                    <div className={`absolute inset-0 w-full h-full transition-opacity duration-500 ${isActive ? "opacity-0 pointer-events-none" : "opacity-80 group-hover:opacity-100"}`}>
                      <LottiePlayer src={item.cutout} autoplay loop style={{ width: '100%', height: '100%', objectFit: 'contain' }} />
                    </div>
                  ) : (
                    <img src={item.cutout} alt="" className={`absolute inset-0 w-full h-full object-contain transition-opacity duration-500 ${isActive ? "opacity-0" : "opacity-80 group-hover:opacity-100"}`} />
                  )}
                  
                  {/* Neon Green Active Overlay Block */}
                  <div className={`absolute inset-0 bg-[#a3ff12] flex items-center justify-center transition-opacity duration-500 ${isActive ? "opacity-100" : "opacity-0"}`}>
                    {isActive && (
                      <div className="flex items-center gap-2 text-black">
                        <span className="text-sm md:text-base font-bold tracking-widest uppercase">{item.title}</span>
                        <div
                          onClick={() => goToVertical(i)}
                          className="w-6 h-6 flex items-center justify-center cursor-pointer hover:bg-black/10 rounded-sm transition-colors"
                        >
                          <HiArrowUp className="w-4 h-4" />
                        </div>
                      </div>
                    )}
                  </div>
                </div>
                
                {/* Text below thumbnail when inactive */}
                <div className={`flex items-center gap-3 mt-3 transition-opacity duration-300 ${isActive ? "opacity-0 invisible" : "opacity-100"}`}>
                  <span className="text-xs font-mono text-white/50">{item.num}</span>
                  <span className="text-xs md:text-sm tracking-widest font-medium text-white/40 group-hover:text-white transition-colors duration-300 uppercase">
                    {item.title}
                  </span>
                </div>
              </div>
            );
          })}
        </div>
      </div>
    </section>
  );
}
