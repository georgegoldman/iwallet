"use client";

import { useState } from "react";
import { toast } from "sonner";
import dynamic from 'next/dynamic';

const ArchitectureSVG = dynamic(() => import('../components/ArchitectureSVG'), { ssr: false });



export default function Home() {
  const [email, setEmail] = useState("");
  const [loading, setLoading] = useState(false);
  const [submitted, setSubmitted] = useState(false);

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!email) return;

    setLoading(true);
    try {
      const baseUrl = process.env.NEXT_PUBLIC_BACKEND_URL || "http://localhost:3000";
      const res = await fetch(`${baseUrl}/waitlist`, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
        },
        body: JSON.stringify({ email }),
      });

      const data = await res.json();
      if (!res.ok) {
        throw new Error(data.error || "Failed to join waitlist");
      }

      setSubmitted(true);
      toast.success("Successfully joined the waitlist!");
    } catch (err: any) {
      toast.error(err.message);
    } finally {
      setLoading(false);
    }
  };

  return (
    <main className="bg-[#FAF9F5] min-h-screen text-[#111] font-sans flex flex-col selection:bg-[#E4FF33]">
      
      {/* Navigation */}
      <header className="fixed top-0 left-0 right-0 z-50 w-full bg-[#FAF9F5]/85 backdrop-blur-md border-b border-gray-200/50">
        <nav className="w-full max-w-7xl mx-auto px-6 py-4 flex items-center justify-between">
          <div className="flex items-center gap-3">
            {/* Logo Icon */}
            <svg width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" className="text-black">
              <path d="M12 2L2 7l10 5 10-5-10-5z" />
              <path d="M2 17l10 5 10-5" />
              <path d="M2 12l10 5 10-5" />
            </svg>
            <span className="font-semibold text-xl tracking-tight">iWallet</span>
          </div>

          <div className="flex items-center gap-6">
            <button 
              className="bg-[#E4FF33] text-black px-4 md:px-6 py-2 md:py-2.5 rounded-full text-sm md:text-[15px] font-medium hover:bg-[#d4ed22] transition-colors flex items-center gap-1.5 md:gap-2 whitespace-nowrap" 
              onClick={() => {
                document.getElementById('waitlist-section')?.scrollIntoView({ behavior: 'smooth' });
                setTimeout(() => document.getElementById('emailInput')?.focus(), 500);
              }}
            >
              Get Early Access
              <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
                <path d="M7 17L17 7M7 7h10v10"/>
              </svg>
            </button>
          </div>
        </nav>
      </header>

      {/* Hero Section */}
      <div className="flex-1 w-full max-w-7xl mx-auto px-6 pt-32 pb-32 flex flex-col lg:flex-row items-center justify-between gap-16">
        
        {/* Left Column - Content */}
        <div className="flex-1 max-w-2xl flex flex-col items-start z-10">
          <span className="text-gray-400 font-medium mb-6 text-[15px]">
            iWallet Infrastructure
          </span>
          
          <h1 className="text-[4rem] md:text-[5.5rem] leading-[1.05] font-medium tracking-tight mb-8 text-[#111]">
            Secure wallets for<br />autonomous AI
            {/* Inline circle detail from the design */}
            <span className="inline-flex items-center justify-center w-12 h-12 rounded-full border border-gray-300 bg-white shadow-sm ml-4 align-middle -mt-6">
              <span className="w-6 h-1 rounded-full bg-gray-300"></span>
            </span>
          </h1>
          
          <p className="text-[17px] text-gray-500 mb-12 max-w-[420px] leading-relaxed">
            iWallet empowers your AI agents to execute gasless on-chain transactions autonomously using zero-knowledge policies, without ever compromising your private keys.
          </p>

          {/* Rating Badge */}
          <div className="flex items-center gap-2 px-5 py-2.5 rounded-full border-2 border-black bg-white shadow-[2px_2px_0px_0px_rgba(0,0,0,1)] mb-12">
            <svg width="16" height="16" viewBox="0 0 24 24" fill="currentColor" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" className="text-black">
              <polygon points="12 2 15.09 8.26 22 9.27 17 14.14 18.18 21.02 12 17.77 5.82 21.02 7 14.14 2 9.27 8.91 8.26 12 2"/>
            </svg>
            <span className="text-[15px] font-semibold text-black">Rated 4.97/5 from over 600 reviews.</span>
          </div>

          {/* Jump to Architecture Button */}
          <div className="w-full max-w-[420px]">
            <button 
              onClick={() => {
                document.getElementById('architecture-section')?.scrollIntoView({ behavior: 'smooth' });
              }}
              className="bg-black text-white px-8 py-4 rounded-full text-[15px] font-medium hover:bg-gray-800 transition-colors whitespace-nowrap shadow-md inline-flex items-center gap-2"
            >
              Explore Architecture
              <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
                <path d="M12 5v14M19 12l-7 7-7-7"/>
              </svg>
            </button>
          </div>
        </div>

        {/* Right Column - Hero Graphic (Hidden on mobile) */}
        <div className="hidden lg:flex flex-1 w-full items-center justify-end relative h-[500px] mt-0">
          <svg 
            viewBox="0 0 24 24" 
            fill="none" 
            stroke="currentColor" 
            strokeWidth="1.5" 
            strokeLinecap="round" 
            strokeLinejoin="round" 
            className="w-[400px] h-[400px] text-[#111] drop-shadow-2xl"
          >
            <path d="M12 2L2 7l10 5 10-5-10-5z" />
            <path d="M2 17l10 5 10-5" />
            <path d="M2 12l10 5 10-5" />
          </svg>
        </div>
      </div>

      {/* Architecture Section */}
      <section id="architecture-section" className="w-full bg-[#0F0F0F] text-[#EFEFEF] py-32 px-6 border-t-8 border-[#E4FF33]">
        <div className="max-w-7xl mx-auto flex flex-col gap-12">
          <div className="max-w-3xl">
            <h2 className="text-[#E4FF33] font-semibold text-[13px] tracking-[0.2em] uppercase mb-5">Trustless ZK Agentic Authorization</h2>
            <h3 className="text-[2.5rem] md:text-[3.5rem] leading-[1.1] font-medium tracking-tight mb-8 text-white">
              The importance of architectural sovereignty.
            </h3>
            <p className="text-gray-400 text-[17px] leading-relaxed mb-12">
              Traditional "Web3 AI Agents" fall into the Custodial Trap: the backend server generates the agent's private keys, fundamentally creating a bank where users must trust developers. IWallet combines Groth16 zero-knowledge proofs over the BN254 curve, Trusted Execution Environments (TEEs), and Sui's Programmable Transaction Blocks (PTBs) to achieve true cryptographic sovereignty.
            </p>
          </div>

          {/* Interactive 2D Architecture Canvas */}
          <ArchitectureSVG />
          
          <div className="grid grid-cols-1 md:grid-cols-2 gap-6 mt-12">
            {/* Feature 1 */}
            <div className="bg-[#1A1A1A] p-6 md:p-10 rounded-[24px] border border-white/5 relative overflow-hidden group hover:border-[#E4FF33]/50 transition-colors duration-500">
              <div className="absolute top-0 right-0 p-6 md:p-8 opacity-10 text-white group-hover:text-[#E4FF33] transition-colors duration-500">
                <svg className="w-12 h-12 md:w-16 md:h-16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1"><path d="M12 22s8-4 8-10V5l-8-3-8 3v7c0 6 8 10 8 10z"/></svg>
              </div>
              <h4 className="text-xl md:text-2xl font-medium text-white mb-4 relative z-10 pr-10 md:pr-0">Non-Custodial Genesis</h4>
              <p className="text-gray-400 leading-relaxed text-[14px] md:text-[15px] relative z-10">
                The secret witness is generated locally in your browser and locked inside an `IIdentity` Shared Object on Sui. The agent acts only as an authorized proxy. If the agent infrastructure goes offline, you maintain ultimate sovereignty and can generate ZK proofs locally to recover funds.
              </p>
            </div>
            
            {/* Feature 2 */}
            <div className="bg-[#1A1A1A] p-6 md:p-10 rounded-[24px] border border-white/5 relative overflow-hidden group hover:border-[#E4FF33]/50 transition-colors duration-500">
              <div className="absolute top-0 right-0 p-6 md:p-8 opacity-10 text-white group-hover:text-[#E4FF33] transition-colors duration-500">
                <svg className="w-12 h-12 md:w-16 md:h-16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1"><rect x="2" y="3" width="20" height="14" rx="2" ry="2"/><line x1="8" y1="21" x2="16" y2="21"/><line x1="12" y1="17" x2="12" y2="21"/></svg>
              </div>
              <h4 className="text-xl md:text-2xl font-medium text-white mb-4 relative z-10 pr-10 md:pr-0">Secure Execution Enclave</h4>
              <p className="text-gray-400 leading-relaxed text-[14px] md:text-[15px] relative z-10">
                The iWallet Agent runs securely within an Intel SGX Trusted Execution Environment (TEE). It operates completely blind to the user's secret keys, executing only the approved cryptographic steps while strictly adhering to your predefined mathematical policies.
              </p>
            </div>

            {/* Feature 3 */}
            <div className="bg-[#1A1A1A] p-6 md:p-10 rounded-[24px] border border-white/5 relative overflow-hidden group hover:border-[#E4FF33]/50 transition-colors duration-500">
              <div className="absolute top-0 right-0 p-6 md:p-8 opacity-10 text-white group-hover:text-[#E4FF33] transition-colors duration-500">
                <svg className="w-12 h-12 md:w-16 md:h-16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1" strokeLinecap="round" strokeLinejoin="round">
                  <path d="M21 16V8a2 2 0 0 0-1-1.73l-7-4a2 2 0 0 0-2 0l-7 4A2 2 0 0 0 3 8v8a2 2 0 0 0 1 1.73l7 4a2 2 0 0 0 2 0l7-4A2 2 0 0 0 21 16z" />
                  <circle cx="12" cy="12" r="4" />
                </svg>
              </div>
              <h4 className="text-xl md:text-2xl font-medium text-white mb-4 relative z-10 pr-10 md:pr-0">On-Chain Intent Binding</h4>
              <p className="text-gray-400 leading-relaxed text-[14px] md:text-[15px] relative z-10">
                The user defines intent bounds (e.g., maximum swap amount) locally. The system computes a Poseidon hash of these intents combined with a 256-bit bitmask array of zero-knowledge limits, binding the user's intent to the on-chain smart contract prior to execution.
              </p>
            </div>

            {/* Feature 4 */}
            <div className="bg-[#1A1A1A] p-6 md:p-10 rounded-[24px] border border-white/5 relative overflow-hidden group hover:border-[#E4FF33]/50 transition-colors duration-500">
              <div className="absolute top-0 right-0 p-6 md:p-8 opacity-10 text-white group-hover:text-[#E4FF33] transition-colors duration-500">
                <svg className="w-12 h-12 md:w-16 md:h-16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1"><polygon points="13 2 3 14 12 14 11 22 21 10 12 10 13 2"/></svg>
              </div>
              <h4 className="text-xl md:text-2xl font-medium text-white mb-4 relative z-10 pr-10 md:pr-0">Gasless Agentic UX</h4>
              <p className="text-gray-400 leading-relaxed text-[14px] md:text-[15px] relative z-10">
                IWallet eliminates the need for ephemeral wallets to hold network gas. By utilizing Sui's Programmable Transaction Blocks (PTBs) and Sponsored Transactions, the architecture achieves a frictionless experience—routing trades directly into DEXs like Cetus and Bluefin.
              </p>
            </div>
          </div>
        </div>
      </section>
      {/* Bottom Waitlist Section */}
      <section id="waitlist-section" className="w-full bg-[#FAF9F5] py-32 px-6 flex flex-col items-center justify-center text-center">
        <h2 className="text-4xl md:text-5xl font-medium tracking-tight mb-6 text-[#111]">
          Ready to take back your sovereignty?
        </h2>
        <p className="text-gray-500 text-lg mb-12 max-w-2xl">
          Join the waitlist today to get early access to the most secure, non-custodial wallet infrastructure for AI agents.
        </p>
        
        {/* Waitlist Form Area */}
        <div className="w-full max-w-[420px]">
          {submitted ? (
            <div className="w-full p-6 rounded-2xl border border-gray-200 bg-white/50 backdrop-blur-sm text-left">
              <h3 className="text-xl font-semibold text-black mb-2">You're on the list!</h3>
              <p className="text-gray-500 text-[15px]">Keep an eye on your inbox for updates.</p>
            </div>
          ) : (
            <form onSubmit={handleSubmit} className="flex flex-col sm:flex-row gap-3">
              <input
                id="emailInput"
                type="email"
                placeholder="Enter your email"
                className="flex-1 bg-white border border-gray-200 px-6 py-4 rounded-full text-[15px] outline-none placeholder:text-gray-400 focus:border-black focus:ring-1 focus:ring-black transition-all shadow-sm text-left"
                value={email}
                onChange={(e) => setEmail(e.target.value)}
                required
              />
              <button
                type="submit"
                disabled={loading}
                className="bg-black text-white px-8 py-4 rounded-full text-[15px] font-medium hover:bg-gray-800 transition-colors disabled:opacity-70 whitespace-nowrap shadow-md"
              >
                {loading ? "Joining..." : "Join Waitlist"}
              </button>
            </form>
          )}
        </div>
      </section>
      
    </main>
  );
}
