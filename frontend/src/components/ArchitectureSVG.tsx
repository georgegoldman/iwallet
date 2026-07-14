"use client";

import { useRef, useEffect, useState } from "react";
import { motion, AnimatePresence } from "framer-motion";

// Adjusted scale down slightly from 34 to 30 to prevent clipping
const S = 30; 
function iso(x: number, y: number, z: number): [number, number] {
  return [(x - y) * Math.cos(Math.PI / 6) * S, ((x + y) * Math.sin(Math.PI / 6) - z) * S];
}
function box(ctx: CanvasRenderingContext2D, cx: number, cy: number, x: number, y: number, z: number, w: number, d: number, h: number, top: string, left: string, right: string, stroke = "rgba(255,255,255,0.25)", sw = 1.0) {
  const p = [iso(x,y,z),iso(x+w,y,z),iso(x+w,y+d,z),iso(x,y+d,z),iso(x,y,z+h),iso(x+w,y,z+h),iso(x+w,y+d,z+h),iso(x,y+d,z+h)].map(([px,py])=>[cx+px,cy+py] as [number,number]);
  const face=(idx:number[],fill:string)=>{ ctx.beginPath(); ctx.moveTo(...p[idx[0]]); idx.slice(1).forEach(i=>ctx.lineTo(...p[i])); ctx.closePath(); ctx.fillStyle=fill; ctx.fill(); ctx.strokeStyle=stroke; ctx.lineWidth=sw; ctx.stroke(); };
  face([4,5,6,7],top); face([7,6,2,3],left); face([4,7,3,0],right);
}
function dLine(ctx: CanvasRenderingContext2D, cx: number, cy: number, x1:number,y1:number,z1:number, x2:number,y2:number,z2:number, color="rgba(255,255,255,0.15)") {
  const [ax,ay]=iso(x1,y1,z1); const [bx,by]=iso(x2,y2,z2);
  ctx.beginPath(); ctx.setLineDash([6,8]); ctx.moveTo(cx+ax,cy+ay); ctx.lineTo(cx+bx,cy+by); ctx.strokeStyle=color; ctx.lineWidth=1.5; ctx.stroke(); ctx.setLineDash([]);
}
function particle(ctx: CanvasRenderingContext2D, x1:number,y1:number, x2:number,y2:number, t:number, color:string, size=4.5) {
  const px=x1+(x2-x1)*t, py=y1+(y2-y1)*t;
  const g=ctx.createRadialGradient(px,py,0,px,py,size*4); g.addColorStop(0,color+"e6"); g.addColorStop(1,color+"00");
  ctx.beginPath(); ctx.arc(px,py,size*4,0,Math.PI*2); ctx.fillStyle=g; ctx.fill();
  ctx.beginPath(); ctx.arc(px,py,size,0,Math.PI*2); ctx.fillStyle=color; ctx.fill();
}
function glow(ctx: CanvasRenderingContext2D, x:number,y:number,r:number,color:string) {
  const g=ctx.createRadialGradient(x,y,0,x,y,r); g.addColorStop(0,color+"40"); g.addColorStop(1,color+"00");
  ctx.beginPath(); ctx.arc(x,y,r,0,Math.PI*2); ctx.fillStyle=g; ctx.fill();
}
function arw(ctx: CanvasRenderingContext2D, x1:number,y1:number,x2:number,y2:number,color:string) {
  ctx.beginPath(); ctx.moveTo(x1,y1); ctx.lineTo(x2,y2); ctx.strokeStyle=color; ctx.lineWidth=2.0; ctx.stroke();
  const a=Math.atan2(y2-y1,x2-x1);
  ctx.beginPath(); ctx.moveTo(x2,y2); ctx.lineTo(x2-12*Math.cos(a-0.4),y2-12*Math.sin(a-0.4)); ctx.lineTo(x2-12*Math.cos(a+0.4),y2-12*Math.sin(a+0.4)); ctx.closePath(); ctx.fillStyle=color; ctx.fill();
}

const STEPS=[
  {num:"01",title:"USER PROMPT & AGENT TRANSACTION",sub:"User prompt → Agent builds transaction"},
  {num:"02",title:"GENERATE IDENTITY LOCALLY",sub:"Browser uses secret to generate identity"},
  {num:"03",title:"FETCH AGENT POLICY",sub:"Browser calls backend for agent policy"},
  {num:"04",title:"VALIDATE IDENTITY & POLICY",sub:"Contract validates identity and policy"},
  {num:"05",title:"RELEASE FUNDS TO AGENT",sub:"Contract releases USDC to the agent"},
];

function IsoCanvas({activeStep}:{activeStep:number}){
  const ref=useRef<HTMLCanvasElement>(null);
  const raf=useRef(0); const tick=useRef(0);
  
  const activeRef = useRef(activeStep);
  useEffect(() => { activeRef.current = activeStep; }, [activeStep]);
  
  const currentOp = useRef([1, 0, 0, 0, 0]);

  useEffect(()=>{
    const c=ref.current!; const ctx=c.getContext("2d")!;
    const dpr=window.devicePixelRatio||1;
    c.width=c.offsetWidth*dpr; c.height=c.offsetHeight*dpr;
    const W=c.offsetWidth,H=c.offsetHeight;
    const scaleFactor = W < 768 ? W / 600 : 1;
    ctx.scale(dpr * scaleFactor, dpr * scaleFactor);
      
    // Calculate logical width and height
    const lW = W / scaleFactor;
    const lH = H / scaleFactor;

    const loop=()=>{ 
      const active = activeRef.current;
      for (let i = 0; i < 5; i++) {
        const target = i <= active ? 1 : 0;
        currentOp.current[i] += (target - currentOp.current[i]) * 0.08;
      }

      ctx.clearRect(0,0,lW,lH); 
      // Adjusted cx and cy offset to center the diagram perfectly
      const cx = lW/2 + 15; const cy = lH/2 + 25;

      ctx.globalAlpha = 1;
      for(let i=-6;i<=6;i+=1.5){ dLine(ctx,cx,cy,i,-6,-.5,i,6,-.5); dLine(ctx,cx,cy,-6,i,-.5,6,i,-.5); }

      const t = tick.current;

      const drawWithOp = (op: number, drawFn: (dropY: number) => void) => {
        if (op > 0.01) {
          ctx.save();
          ctx.globalAlpha = op;
          const dropY = (1 - op) * 40;
          drawFn(dropY);
          ctx.restore();
        }
      }

      // 1. Coins & Wallet (Logical Step 4)
      drawWithOp(currentOp.current[4], (dropY) => {
        const isMain = active === 4;
        const cyDrop = cy - dropY;
        
        arw(ctx, cx+iso(-1.5, 4.25, 0.5)[0], cyDrop+iso(-1.5, 4.25, 0.5)[1], cx+iso(-3.75, 4.25, 0.5)[0], cyDrop+iso(-3.75, 4.25, 0.5)[1], "rgba(255,200,50,0.4)");
        if(isMain) [0,0.5].forEach(o=>particle(ctx, cx+iso(-1.5, 4.25, 0.5)[0], cyDrop+iso(-1.5, 4.25, 0.5)[1], cx+iso(-3.75, 4.25, 0.5)[0], cyDrop+iso(-3.75, 4.25, 0.5)[1], ((t*0.015+o)%1), "#ffcc33", 5.5));

        arw(ctx, cx+iso(-3.75, 4.25, 0.5)[0], cyDrop+iso(-3.75, 4.25, 0.5)[1], cx+iso(-3.5, -3.5, 2)[0], cyDrop+iso(-3.5, -3.5, 2)[1], "rgba(255,200,50,0.4)");
        if(isMain) [0,0.5].forEach(o=>particle(ctx, cx+iso(-3.75, 4.25, 0.5)[0], cyDrop+iso(-3.75, 4.25, 0.5)[1], cx+iso(-3.5, -3.5, 2)[0], cyDrop+iso(-3.5, -3.5, 2)[1], ((t*0.015+o+0.3)%1), "#ffcc33", 5.5));

        // Shared Obj to Agents (Release of Funds)
        arw(ctx, cx+iso(-3.5, -3.5, 2)[0], cyDrop+iso(-3.5, -3.5, 2)[1], cx+iso(3.5, -0.5, 1.5)[0], cyDrop+iso(3.5, -0.5, 1.5)[1], "rgba(255,200,50,0.4)");
        if(isMain) [0,0.5].forEach(o=>particle(ctx, cx+iso(-3.5, -3.5, 2)[0], cyDrop+iso(-3.5, -3.5, 2)[1], cx+iso(3.5, -0.5, 1.5)[0], cyDrop+iso(3.5, -0.5, 1.5)[1], ((t*0.015+o+0.6)%1), "#ffcc33", 5.5));

        [0,0.28,0.56].forEach((oz,i)=>{ 
          const [px,py]=iso(-3.5,-3.5,2+oz); 
          ctx.save(); ctx.translate(cx+px,cyDrop+py); ctx.scale(1,0.44); 
          ctx.beginPath(); ctx.arc(0,0,32,0,Math.PI*2); // Increased coin radius
          ctx.fillStyle=i===2?"rgba(220,170,30,0.75)":"rgba(180,130,20,0.5)"; ctx.fill(); 
          ctx.strokeStyle=i===2?"rgba(255,210,50,1)":"rgba(200,150,30,0.5)"; ctx.lineWidth=i===2?2:1; ctx.stroke(); 
          ctx.restore(); 
        });
        if(isMain) glow(ctx, cx+iso(-3.5,-3.5,3)[0], cyDrop+iso(-3.5,-3.5,3)[1], 80, "#ffaa00");
        ctx.fillStyle="rgba(255,210,60,0.9)"; ctx.font="bold 14px monospace"; ctx.textAlign="center"; ctx.fillText("USDC", cx+iso(-3.5,-3.5,3)[0], cyDrop+iso(-3.5,-3.5,3)[1]);

        const wGlow = isMain ? "rgba(255,200,50,0.7)" : "rgba(255,255,255,0.15)";
        box(ctx,cx,cyDrop,-4.5,3.5,0, 1.5,1.5,1, "rgba(22,22,34,0.95)","rgba(15,15,26,0.95)","rgba(12,12,22,0.95)", wGlow);
        const [wx,wy]=iso(-3.75,4.25,1.1); ctx.fillStyle="rgba(255,255,255,0.8)"; ctx.font="bold 13px monospace"; ctx.textAlign="center"; ctx.fillText("▣ wallet",cx+wx,cyDrop+wy); 
      });

      // 2. Secret (Logical Step 1)
      drawWithOp(currentOp.current[1], (dropY) => {
        const isMain = active === 1;
        const cyDrop = cy - dropY;
        
        if(isMain) {
          const [mx,my] = iso(-0.5, -0.5, 5.2);
          ctx.fillStyle="rgba(255,60,60,0.2)"; ctx.beginPath(); ctx.roundRect(cx+mx-35,cyDrop+my-12,70,24,6); ctx.fill(); // Increased badge size
          ctx.fillStyle="rgba(255,100,100,1)"; ctx.font="bold 12px monospace"; ctx.textAlign="center"; ctx.textBaseline="middle"; ctx.fillText("identity gen",cx+mx,cyDrop+my);
        }

        const keyBob = isMain ? Math.sin(t*0.05)*0.25 : 0;
        const [kx,ky]=iso(-0.5, -0.5, 4.0+keyBob); 
        if(isMain) glow(ctx,cx+kx,cyDrop+ky,75,"#ff4444");
        ctx.font="32px serif"; ctx.textAlign="center"; ctx.textBaseline="middle"; ctx.fillText("🔑",cx+kx,cyDrop+ky); // Increased emoji size
        ctx.fillStyle="rgba(255,80,80,0.9)"; ctx.font="bold 12px monospace"; ctx.textBaseline="alphabetic"; ctx.fillText("secret",cx+kx,cyDrop+ky+24);
      });

      // 3. Browser (Logical Step 0)
      drawWithOp(currentOp.current[0], (dropY) => {
        const isBrowserActive = active <= 2;
        const cyDrop = cy - dropY;
        
        const bGlow = isBrowserActive ? "rgba(60,140,255,0.8)" : "rgba(255,255,255,0.2)";
        box(ctx,cx,cyDrop,-1.5,-1.5,1.5, 2,2,1.2, "rgba(18,18,30,0.95)","rgba(12,12,22,0.95)","rgba(10,10,18,0.95)", bGlow);
        const [bx,by]=iso(-0.5,-0.5,2.8); ctx.fillStyle="rgba(255,255,255,0.9)"; ctx.font="bold 14px monospace"; ctx.textAlign="center"; ctx.fillText("browser",cx+bx,cyDrop+by);
      });

      // 4. Contract (Logical Step 3)
      drawWithOp(currentOp.current[3], (dropY) => {
        const isMain = active === 3;
        const cyDrop = cy - dropY;
        
        arw(ctx, cx+iso(2.75, 2.1, 0.5)[0], cyDrop+iso(2.75, 2.1, 0.5)[1], cx+iso(-0.5, 4.25, 0.5)[0], cyDrop+iso(-0.5, 4.25, 0.5)[1], "rgba(60,140,255,0.4)");
        if(isMain) [0,0.5].forEach(o=>particle(ctx, cx+iso(2.75, 2.1, 0.5)[0], cyDrop+iso(2.75, 2.1, 0.5)[1], cx+iso(-0.5, 4.25, 0.5)[0], cyDrop+iso(-0.5, 4.25, 0.5)[1], ((t*0.015+o)%1), "#4d8dff", 5.5));

        // Policy to Contract (Contract validates policy)
        dLine(ctx, cx, cyDrop, 2.75, 3.8, 0.5, -0.5, 4.25, 0.5, "rgba(200,200,220,0.5)");
        if(isMain) [0,0.5].forEach(o=>particle(ctx, cx+iso(2.75, 3.8, 0.5)[0], cyDrop+iso(2.75, 3.8, 0.5)[1], cx+iso(-0.5, 4.25, 0.5)[0], cyDrop+iso(-0.5, 4.25, 0.5)[1], ((t*0.015+o+0.2)%1), "#cccccc", 5));

        const cGlow = isMain ? "rgba(255,255,255,0.6)" : "rgba(255,255,255,0.15)";
        box(ctx,cx,cyDrop,-1.5,3.5,0, 2,1.5,1, "rgba(20,20,32,0.9)","rgba(14,14,24,0.9)","rgba(11,11,20,0.9)", cGlow);
        const [clx,cly]=iso(-0.5,4.25,1.1); ctx.fillStyle="rgba(255,255,255,0.85)"; ctx.font="bold 13px monospace"; ctx.textAlign="center"; ctx.fillText("contract",cx+clx,cyDrop+cly);
      });

      // 5. Agents (Logical Step 0)
      drawWithOp(currentOp.current[0], (dropY) => {
        const isMain = active === 0;
        const cyDrop = cy - dropY;
        
        [[2.5,-1.5,1.5], [3.5,-0.5,1.5], [4.5,0.5,1.5]].forEach((pos, i) => {
          arw(ctx, cx+iso(pos[0], pos[1], pos[2])[0], cyDrop+iso(pos[0], pos[1], pos[2])[1], cx+iso(-0.5, -0.5, 1.5)[0], cyDrop+iso(-0.5, -0.5, 1.5)[1], "rgba(60,140,255,0.4)");
          if(isMain) [0,0.5].forEach(o=>particle(ctx, cx+iso(pos[0], pos[1], pos[2])[0], cyDrop+iso(pos[0], pos[1], pos[2])[1], cx+iso(-0.5, -0.5, 1.5)[0], cyDrop+iso(-0.5, -0.5, 1.5)[1], ((t*0.02+o+i*0.2)%1), "#4d8dff", 5));
        });

        const aGlow = isMain ? "rgba(60,140,255,0.7)" : "rgba(255,255,255,0.2)";
        [[2.5,-1.5,1.5], [3.5,-0.5,1.5], [4.5,0.5,1.5]].forEach(([ax,ay,az], i) => {
          const bob = isMain ? Math.sin(t*0.045+i*1.3)*0.15 : 0;
          box(ctx,cx,cyDrop,ax,ay,az+bob, 1.2,0.8,0.8, "rgba(18,55,185,0.6)","rgba(13,42,150,0.5)","rgba(10,33,120,0.4)", aGlow);
          [-0.15,0.15].forEach(ox=>{ const [ex,ey]=iso(ax+0.6+ox,ay+0.4,az+bob+0.82); ctx.beginPath(); ctx.arc(cx+ex,cyDrop+ey,2.5,0,Math.PI*2); ctx.fillStyle="rgba(120,200,255,1)"; ctx.fill(); });
        });
      });

      // 6. ZK Prover, Policy, Backend (Logical Step 2)
      drawWithOp(currentOp.current[2], (dropY) => {
        const isMain = active === 2;
        const cyDrop = cy - dropY;
        
        arw(ctx, cx+iso(-0.5, -0.5, 1.5)[0], cyDrop+iso(-0.5, -0.5, 1.5)[1], cx+iso(2, 2, 0.5)[0], cyDrop+iso(2, 2, 0.5)[1], "rgba(60,140,255,0.4)");
        if(isMain) [0,0.5].forEach(o=>particle(ctx, cx+iso(-0.5, -0.5, 1.5)[0], cyDrop+iso(-0.5, -0.5, 1.5)[1], cx+iso(2, 2, 0.5)[0], cyDrop+iso(2, 2, 0.5)[1], ((t*0.015+o)%1), "#4d8dff", 5.5));

        arw(ctx, cx+iso(5.75, 5.75, 0.5)[0], cyDrop+iso(5.75, 5.75, 0.5)[1], cx+iso(2.75, 3.8, 0.5)[0], cyDrop+iso(2.75, 3.8, 0.5)[1], "rgba(150,150,170,0.4)");
        if(isMain) [0,0.5].forEach(o=>particle(ctx, cx+iso(5.75, 5.75, 0.5)[0], cyDrop+iso(5.75, 5.75, 0.5)[1], cx+iso(2.75, 3.8, 0.5)[0], cyDrop+iso(2.75, 3.8, 0.5)[1], ((t*0.015+o)%1), "#999999", 4.5));

        // Browser to Backend (Browser calls backend for policy)
        dLine(ctx, cx, cyDrop, -0.5, -0.5, 1.5, 5.75, 5.75, 0.5, "rgba(150,150,170,0.5)");
        if(isMain) [0,0.5].forEach(o=>particle(ctx, cx+iso(-0.5, -0.5, 1.5)[0], cyDrop+iso(-0.5, -0.5, 1.5)[1], cx+iso(5.75, 5.75, 0.5)[0], cyDrop+iso(5.75, 5.75, 0.5)[1], ((t*0.015+o+0.2)%1), "#cccccc", 4.5));

        const [c1x,c1y]=iso(1,1,0); const [c2x,c2y]=iso(4.5,4.5,0);
        const minX=Math.min(cx+c1x,cx+c2x)-15, minY=Math.min(cyDrop+c1y,cyDrop+c2y)-15;
        const W2=Math.abs(cx+c2x-(cx+c1x))+30, H2=Math.abs(cyDrop+c2y-(cyDrop+c1y))+30;
        ctx.strokeStyle="rgba(255,255,255,0.15)"; ctx.lineWidth=1.5; ctx.setLineDash([6,8]);
        ctx.beginPath(); ctx.roundRect(minX,minY,W2,H2,20); ctx.stroke(); ctx.setLineDash([]);

        const zGlow = active >= 2 ? "rgba(60,140,255,0.7)" : "rgba(255,255,255,0.2)";
        box(ctx,cx,cyDrop,1.5,1.5,0.2, 2.5,1.2,0.8, "rgba(14,55,190,0.45)","rgba(10,42,155,0.35)","rgba(8,33,128,0.28)", zGlow);
        const [zkx,zky]=iso(2.75,2.1,1.1); ctx.fillStyle="rgba(100,175,255,0.95)"; ctx.font="bold 13px monospace"; ctx.textAlign="center"; ctx.fillText("zk prover",cx+zkx,cyDrop+zky);

        const pGlow = isMain ? "rgba(255,255,255,0.5)" : "rgba(255,255,255,0.2)";
        box(ctx,cx,cyDrop,1.5,3.2,0.2, 2.5,1.2,0.8, "rgba(20,20,32,0.85)","rgba(14,14,24,0.8)","rgba(11,11,20,0.7)", pGlow);
        const [plx,ply]=iso(2.75,3.8,1.1); ctx.fillStyle="rgba(200,200,220,0.85)"; ctx.font="bold 13px monospace"; ctx.textAlign="center"; ctx.fillText("policy",cx+plx,cyDrop+ply);

        const beGlow = isMain ? "rgba(150,150,170,0.7)" : "rgba(255,255,255,0.2)";
        box(ctx,cx,cyDrop,5,5,0, 1.5,1.5,1, "rgba(30,30,40,0.8)","rgba(20,20,30,0.8)","rgba(15,15,25,0.8)", beGlow);
        const [bex,bey]=iso(5.75,5.75,1.1); ctx.fillStyle="rgba(160,160,180,0.85)"; ctx.font="bold 13px monospace"; ctx.textAlign="center"; ctx.fillText("backend",cx+bex,cyDrop+bey);
      });

      tick.current++;
      raf.current=requestAnimationFrame(loop); 
    };
    loop();
    return()=>cancelAnimationFrame(raf.current);
  },[]);

  return <canvas ref={ref} className="w-full h-full"/>;
}

export default function ArchitectureSVG(){
  const [active,setActive]=useState(0);
  const stepRefs=useRef<(HTMLDivElement|null)[]>([]);

  useEffect(()=>{
    if (typeof window !== "undefined" && window.innerWidth < 768) {
      let step = 0;
      const interval = setInterval(() => {
        step = (step + 1) % 5;
        setActive(step);
      }, 2500);
      return () => clearInterval(interval);
    } else {
      const obs=new IntersectionObserver(
        entries=>entries.forEach(e=>{ if(e.isIntersecting) setActive(Number(e.target.getAttribute("data-step"))); }),
        {rootMargin: '-30% 0px -30% 0px', threshold: 0.3}
      );
      stepRefs.current.forEach(el=>{ if(el) obs.observe(el); });
      return()=>obs.disconnect();
    }
  },[]);

  return(
    <div className="w-full mt-10 flex gap-0 relative">
      <div className="w-[320px] flex-shrink-0 relative hidden md:block">
        <div className="absolute left-[35px] md:left-[27px] top-0 bottom-0 flex flex-col items-center pointer-events-none" style={{zIndex:0}}>
          <div className="flex-1 w-[1px]" style={{background:"repeating-linear-gradient(to bottom, rgba(255,255,255,0.2) 0px, rgba(255,255,255,0.2) 4px, transparent 4px, transparent 9px)"}}/>
        </div>
        {STEPS.map((s,i)=>(
          <div key={s.num} ref={el=>{stepRefs.current[i]=el}} data-step={i} className="relative flex items-start gap-4 md:gap-5 py-24 md:py-32">
            <div className="flex-shrink-0 w-[70px] md:w-[54px] flex flex-col items-center" style={{zIndex:1}}>
              <motion.div animate={{scale:active===i?1.2:1,backgroundColor:active===i?"#4d8dff":"transparent",borderColor:active===i?"#4d8dff":"rgba(255,255,255,0.25)"}} transition={{duration:0.3}} className="w-[10px] h-[10px] rounded-sm border rotate-45" style={{marginTop:4}}/>
            </div>
            <motion.div animate={{opacity:active===i?1:0.35}} transition={{duration:0.4}} className="flex-1 rounded-[14px] border overflow-hidden" style={{borderColor:active===i?"rgba(77,141,255,0.3)":"rgba(255,255,255,0.08)",background:"#0d0d0d"}}>
              <div className="flex items-center gap-0 border-b border-white/8">
                <div className="px-4 py-3 border-r border-white/8 flex-shrink-0"><span className="font-mono text-[12px] text-white/60">{s.num}</span></div>
                <div className="px-4 py-3"><span className="font-mono text-[11px] tracking-[0.15em] text-white/70">{s.title}</span></div>
              </div>
              <div className="flex items-center gap-3 px-4 py-3 border-t border-white/5">
                <div className="w-7 h-7 rounded border border-white/15 flex items-center justify-center flex-shrink-0 bg-[#0f1e40]"><span className="text-[#4d8dff] text-[8px] font-mono font-bold">iW</span></div>
                <span className="text-white/35 text-[11px] font-mono leading-tight">{s.sub}</span>
              </div>
            </motion.div>
          </div>
        ))}
      </div>

      <div className="flex-1 w-full min-w-0 md:pl-8">
        <div className="sticky top-32 z-10">
          <div className="w-full rounded-[20px] overflow-hidden border border-white/10 bg-[#0b0b0b] flex flex-col h-[400px] md:h-[min(80vh,540px)] shadow-[0_30px_60px_rgba(0,0,0,0.8)] md:shadow-none">
            <div className="px-7 py-4 border-b border-white/8 h-14 flex items-center flex-shrink-0">
              <AnimatePresence mode="wait">
                <motion.div key={active} initial={{opacity:0,y:-6}} animate={{opacity:1,y:0}} exit={{opacity:0,y:6}} transition={{duration:0.22}}>
                  <span className="font-mono text-[12px] tracking-[0.2em] text-white/75">{STEPS[active].title}</span>
                </motion.div>
              </AnimatePresence>
            </div>
            <div className="flex-1 relative">
              <div className="absolute inset-0">
                <IsoCanvas activeStep={active}/>
              </div>
            </div>
            <div className="px-7 py-3 border-t border-white/8 h-12 flex items-center gap-3 flex-shrink-0">
              <div className="w-6 h-6 rounded bg-[#0f1e40] border border-[#4d8dff]/40 flex items-center justify-center flex-shrink-0"><span className="text-[#4d8dff] text-[8px] font-mono font-bold">iW</span></div>
              <AnimatePresence mode="wait">
                <motion.span key={active} initial={{opacity:0,x:-5}} animate={{opacity:1,x:0}} exit={{opacity:0,x:5}} transition={{duration:0.2}} className="text-white/40 text-[11px] font-mono leading-tight max-w-[80%] truncate">
                  iWallet · {STEPS[active].sub}
                </motion.span>
              </AnimatePresence>
              <div className="ml-auto flex gap-1.5 flex-shrink-0">
                {STEPS.map((_,i)=>(
                  <div key={i} className="rounded-full transition-all duration-500" style={{width:active===i?16:6,height:6,background:active===i?"#4d8dff":"rgba(255,255,255,0.1)",boxShadow:active===i?"0 0 8px #4d8dff":"none"}}/>
                ))}
              </div>
            </div>
          </div>
        </div>
      </div>
    </div>
  );
}
