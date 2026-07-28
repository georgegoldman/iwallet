"use client";

import React, { useState, useEffect, useCallback } from "react";
import Link from "next/link";

interface SlideData {
  id: number;
  sectionLabel?: string;
  title: string;
  subtitle?: string;
  content: React.ReactNode;
}

export default function PitchPage() {
  const [currentSlide, setCurrentSlide] = useState(0);
  const [isFullscreen, setIsFullscreen] = useState(false);
  const totalSlides = 11;

  const nextSlide = useCallback(() => {
    setCurrentSlide((prev) => (prev < totalSlides - 1 ? prev + 1 : prev));
  }, [totalSlides]);

  const prevSlide = useCallback(() => {
    setCurrentSlide((prev) => (prev > 0 ? prev - 1 : prev));
  }, []);

  const toggleFullscreen = () => {
    if (!document.fullscreenElement) {
      document.documentElement.requestFullscreen().then(() => {
        setIsFullscreen(true);
      }).catch(err => {
        console.error(`Error attempting to enable fullscreen: ${err.message}`);
      });
    } else {
      if (document.exitFullscreen) {
        document.exitFullscreen().then(() => {
          setIsFullscreen(false);
        });
      }
    }
  };

  useEffect(() => {
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === "ArrowRight" || e.key === " " || e.key === "PageDown") {
        e.preventDefault();
        nextSlide();
      } else if (e.key === "ArrowLeft" || e.key === "PageUp") {
        e.preventDefault();
        prevSlide();
      } else if (e.key === "Home") {
        e.preventDefault();
        setCurrentSlide(0);
      } else if (e.key === "End") {
        e.preventDefault();
        setCurrentSlide(totalSlides - 1);
      }
    };

    const handleFullscreenChange = () => {
      setIsFullscreen(!!document.fullscreenElement);
    };

    window.addEventListener("keydown", handleKeyDown);
    document.addEventListener("fullscreenchange", handleFullscreenChange);

    return () => {
      window.removeEventListener("keydown", handleKeyDown);
      document.removeEventListener("fullscreenchange", handleFullscreenChange);
    };
  }, [nextSlide, prevSlide, totalSlides]);

  return (
    <div className="relative min-h-screen w-full bg-[#0F1717] text-[#E0E8E8] font-sans overflow-hidden select-none flex flex-col justify-between">
      {/* Top Header / Bar */}
      <header className="absolute top-0 left-0 right-0 z-50 flex items-center justify-between px-6 py-4 bg-[#0F1717]/80 backdrop-blur-md border-b border-[#1E3030]">
        <div className="flex items-center gap-3">
          <Link
            href="/"
            className="flex items-center gap-2 text-xs font-semibold uppercase tracking-wider text-[#4DA2A5] hover:text-[#00A896] transition-colors bg-[#1A2E2E] px-3 py-1.5 rounded-lg border border-[#2D4A4A]"
          >
            &larr; Exit Pitch
          </Link>
          <span className="text-sm font-bold tracking-wide text-white hidden sm:inline-block">
            iWallet Pitch Deck
          </span>
        </div>

        {/* Slide navigation controls */}
        <div className="flex items-center gap-2">
          <div className="flex items-center bg-[#1A2E2E] rounded-lg p-1 border border-[#2D4A4A]">
            <button
              onClick={prevSlide}
              disabled={currentSlide === 0}
              className="px-3 py-1 text-xs font-semibold text-white disabled:opacity-30 hover:bg-[#00A896]/20 rounded transition-colors"
              title="Previous slide (Left Arrow)"
            >
              Prev
            </button>
            <span className="px-3 text-xs font-mono font-medium text-[#7A9A9A]">
              {currentSlide + 1} / {totalSlides}
            </span>
            <button
              onClick={nextSlide}
              disabled={currentSlide === totalSlides - 1}
              className="px-3 py-1 text-xs font-semibold text-white disabled:opacity-30 hover:bg-[#00A896]/20 rounded transition-colors"
              title="Next slide (Right Arrow / Space)"
            >
              Next
            </button>
          </div>

          <button
            onClick={toggleFullscreen}
            className="hidden md:flex items-center justify-center p-2 text-xs font-semibold text-[#7A9A9A] hover:text-white bg-[#1A2E2E] hover:bg-[#254242] border border-[#2D4A4A] rounded-lg transition-colors"
            title="Toggle Fullscreen"
          >
            {isFullscreen ? "Exit Fullscreen" : "Fullscreen"}
          </button>
        </div>
      </header>

      {/* Main Slide Area */}
      <main className="relative flex-1 w-full max-w-7xl mx-auto px-6 pt-24 pb-20 flex items-center justify-center">
        {/* Slide 1: Title */}
        {currentSlide === 0 && (
          <div className="w-full flex flex-col justify-center items-start animate-fadeIn">
            <div className="flex gap-4 mb-6">
              <img
                src="https://api.dicebear.com/7.x/identicon/svg?seed=wallet"
                alt="Wallet"
                className="w-14 h-14 rounded-xl border-2 border-[#4DA2A5] bg-[#1A2E2E] p-1.5"
              />
              <img
                src="https://api.dicebear.com/7.x/identicon/svg?seed=robot"
                alt="AI Agent"
                className="w-14 h-14 rounded-xl border-2 border-[#4DA2A5] bg-[#1A2E2E] p-1.5"
              />
              <img
                src="https://api.dicebear.com/7.x/identicon/svg?seed=shield"
                alt="Security"
                className="w-14 h-14 rounded-xl border-2 border-[#4DA2A5] bg-[#1A2E2E] p-1.5"
              />
            </div>
            <h1 className="text-5xl sm:text-6xl font-extrabold text-[#00A896] mb-4 tracking-tight">
              iWallet
            </h1>
            <p className="text-xl sm:text-2xl text-[#A0C0C0] max-w-3xl mb-8 leading-relaxed font-light">
              An intelligent banking system providing a secure, non-custodial authorization layer for AI agents.
            </p>
            <div className="bg-[#1A2E2E]/80 border border-[#2D4A4A] rounded-xl p-5 text-sm text-[#7A9A9A] space-y-2">
              <div>
                <span className="inline-block bg-[#4DA2A5] text-white px-2.5 py-0.5 rounded font-bold text-xs mr-2">
                  Sui 2026
                </span>
                <span className="text-[#00A896] font-semibold">Testnet Live</span>
              </div>
              <p>
                Built by <strong className="text-white">Neslabs</strong>
              </p>
              <p className="text-xs text-[#5D7A7A]">HQ: Lagos, Nigeria</p>
            </div>
            <p className="mt-8 text-xs text-[#5D7A7A]">
              Use &larr; &rarr; arrow keys or spacebar to navigate
            </p>
          </div>
        )}

        {/* Slide 2: Terminology */}
        {currentSlide === 1 && (
          <div className="w-full animate-fadeIn">
            <div className="text-xs font-bold uppercase tracking-widest text-[#00A896] mb-2">
              Before we start
            </div>
            <h2 className="text-3xl sm:text-4xl font-bold text-[#4DA2A5] mb-4">
              Three terms. That's all you need.
            </h2>
            <p className="text-lg text-[#A0C0C0] max-w-3xl mb-8">
              Understanding the core primitives that make secure autonomous execution possible on the Sui network.
            </p>
            <div className="grid grid-cols-1 md:grid-cols-3 gap-6">
              <div className="bg-[#1A2E2E]/60 border border-[#2D4A4A] rounded-xl p-6 hover:border-[#00A896] transition-colors">
                <div className="flex items-center justify-between mb-3">
                  <h4 className="text-lg font-bold text-[#00A896]">ZK Proof</h4>
                  <span className="bg-[#2980B9]/20 text-[#3498DB] px-2 py-0.5 rounded text-xs font-semibold">
                    Zero-Knowledge
                  </span>
                </div>
                <p className="text-sm text-[#A0C0C0] leading-relaxed">
                  Proves a statement is true without revealing any underlying data. iWallet uses it to authorize every agent action without exposing your key.
                </p>
              </div>

              <div className="bg-[#1A2E2E]/60 border border-[#2D4A4A] rounded-xl p-6 hover:border-[#00A896] transition-colors">
                <div className="flex items-center justify-between mb-3">
                  <h4 className="text-lg font-bold text-[#00A896]">PTB</h4>
                  <span className="bg-[#27AE60]/20 text-[#2ECC71] px-2 py-0.5 rounded text-xs font-semibold">
                    Programmable Tx
                  </span>
                </div>
                <p className="text-sm text-[#A0C0C0] leading-relaxed">
                  A Sui feature that bundles multiple operations into one atomic step. Withdraw, swap, re-deposit in one unforgeable transaction.
                </p>
              </div>

              <div className="bg-[#1A2E2E]/60 border border-[#2D4A4A] rounded-xl p-6 hover:border-[#00A896] transition-colors">
                <div className="flex items-center justify-between mb-3">
                  <h4 className="text-lg font-bold text-[#00A896]">DeepBook</h4>
                  <span className="bg-[#2980B9]/20 text-[#3498DB] px-2 py-0.5 rounded text-xs font-semibold">
                    Native CLOB
                  </span>
                </div>
                <p className="text-sm text-[#A0C0C0] leading-relaxed">
                  The central limit order book built into Sui. iWallet is the only non-custodial wallet built to execute on it autonomously.
                </p>
              </div>
            </div>
          </div>
        )}

        {/* Slide 3: The Problem */}
        {currentSlide === 2 && (
          <div className="w-full animate-fadeIn">
            <div className="text-xs font-bold uppercase tracking-widest text-[#00A896] mb-2">
              Problem Statement
            </div>
            <h2 className="text-3xl sm:text-4xl font-bold text-[#4DA2A5] mb-4">
              The Architecture is Broken
            </h2>
            <p className="text-lg text-[#A0C0C0] max-w-3xl mb-8">
              As finance moves toward AI-driven execution, the current wallet architecture is fundamentally flawed for autonomous systems.
            </p>
            <div className="grid grid-cols-1 md:grid-cols-3 gap-6">
              <div className="bg-[#1A2E2E]/60 border border-[#2D4A4A] rounded-xl p-6 hover:border-[#E74C3C] transition-colors">
                <div className="flex items-center justify-between mb-3">
                  <h4 className="text-base font-bold text-[#E74C3C]">1. The Agentic Security Flaw</h4>
                  <span className="bg-[#E74C3C]/20 text-[#E74C3C] px-2 py-0.5 rounded text-xs font-semibold">
                    Key Custody
                  </span>
                </div>
                <p className="text-sm text-[#A0C0C0] leading-relaxed">
                  Handing long-lived private keys over to autonomous AI agents creates massive security vulnerabilities and single points of failure.
                </p>
              </div>

              <div className="bg-[#1A2E2E]/60 border border-[#2D4A4A] rounded-xl p-6 hover:border-[#E74C3C] transition-colors">
                <div className="flex items-center justify-between mb-3">
                  <h4 className="text-base font-bold text-[#E74C3C]">2. The Execution Barrier</h4>
                  <span className="bg-[#E74C3C]/20 text-[#E74C3C] px-2 py-0.5 rounded text-xs font-semibold">
                    UX Friction
                  </span>
                </div>
                <p className="text-sm text-[#A0C0C0] leading-relaxed">
                  Advanced DeFi requires deep technical knowledge (slippage, pool IDs, manual signing). This actively gatekeeps average users.
                </p>
              </div>

              <div className="bg-[#1A2E2E]/60 border border-[#2D4A4A] rounded-xl p-6 hover:border-[#E74C3C] transition-colors">
                <div className="flex items-center justify-between mb-3">
                  <h4 className="text-base font-bold text-[#E74C3C]">3. The Attention Tax</h4>
                  <span className="bg-[#E74C3C]/20 text-[#E74C3C] px-2 py-0.5 rounded text-xs font-semibold">
                    Repetition
                  </span>
                </div>
                <p className="text-sm text-[#A0C0C0] leading-relaxed">
                  Executing basic liquidity strategies, claiming yields, and rebalancing requires constant, exhausting manual intervention.
                </p>
              </div>
            </div>
          </div>
        )}

        {/* Slide 4: The Solution */}
        {currentSlide === 3 && (
          <div className="w-full animate-fadeIn">
            <div className="text-xs font-bold uppercase tracking-widest text-[#00A896] mb-2">
              Solution Overview
            </div>
            <h2 className="text-3xl sm:text-4xl font-bold text-[#4DA2A5] mb-4">
              Cryptographic Sovereignty
            </h2>
            <p className="text-lg text-[#A0C0C0] max-w-3xl mb-8">
              Trustless. Non-custodial. Built entirely for AI agent execution.
            </p>
            <div className="grid grid-cols-1 md:grid-cols-3 gap-6 mb-6">
              <div className="bg-[#1A2E2E]/60 border border-[#2D4A4A] rounded-xl p-6 hover:border-[#00A896] transition-colors">
                <div className="flex items-center justify-between mb-3">
                  <h4 className="text-lg font-bold text-[#00A896]">Create</h4>
                  <span className="bg-[#27AE60]/20 text-[#2ECC71] px-2 py-0.5 rounded text-xs font-semibold">
                    Gas Sponsored
                  </span>
                </div>
                <p className="text-sm text-[#A0C0C0] leading-relaxed">
                  Spin up in seconds. One ZK proof. No SUI needed to start.
                </p>
              </div>

              <div className="bg-[#1A2E2E]/60 border border-[#2D4A4A] rounded-xl p-6 hover:border-[#00A896] transition-colors">
                <div className="flex items-center justify-between mb-3">
                  <h4 className="text-lg font-bold text-[#00A896]">Mandate</h4>
                  <span className="bg-[#2980B9]/20 text-[#3498DB] px-2 py-0.5 rounded text-xs font-semibold">
                    On-Chain Rules
                  </span>
                </div>
                <p className="text-sm text-[#A0C0C0] leading-relaxed">
                  Set a budget cap, an expiry, and the venues the agent may touch. Enforced by contract, not by trust.
                </p>
              </div>

              <div className="bg-[#1A2E2E]/60 border border-[#2D4A4A] rounded-xl p-6 hover:border-[#00A896] transition-colors">
                <div className="flex items-center justify-between mb-3">
                  <h4 className="text-lg font-bold text-[#00A896]">Monitor</h4>
                  <span className="bg-[#2980B9]/20 text-[#3498DB] px-2 py-0.5 rounded text-xs font-semibold">
                    Live Control
                  </span>
                </div>
                <p className="text-sm text-[#A0C0C0] leading-relaxed">
                  Every order lands in the live feed. You are always in control and can revoke the policy at any time.
                </p>
              </div>
            </div>

            <div className="bg-[#00A896]/10 border-l-4 border-[#00A896] p-4 rounded-r-xl">
              <p className="text-sm sm:text-base text-[#E0E8E8]">
                <strong className="text-[#00A896]">One sentence. Money moves.</strong> The AI translates plain English intent into an atomic strategy without exposing keys.
              </p>
            </div>
          </div>
        )}

        {/* Slide 5: The Architecture */}
        {currentSlide === 4 && (
          <div className="w-full animate-fadeIn">
            <div className="text-xs font-bold uppercase tracking-widest text-[#00A896] mb-2">
              Architecture
            </div>
            <h2 className="text-3xl sm:text-4xl font-bold text-[#4DA2A5] mb-4">
              Zero Trust. Zero Custody.
            </h2>
            <p className="text-lg text-[#A0C0C0] max-w-3xl mb-8">
              iWallet's execution pipeline guarantees that the user never loses custody and the agent never sees the private key.
            </p>

            {/* Pipeline flowchart */}
            <div className="grid grid-cols-1 sm:grid-cols-2 md:grid-cols-4 gap-4 my-8">
              <div className="bg-[#1A2E2E]/80 border border-[#2D4A4A] rounded-xl p-5 text-center">
                <div className="text-xs font-bold text-[#00A896] uppercase tracking-wider mb-2">
                  01. Browser
                </div>
                <div className="text-base font-semibold text-white">Witness Generated</div>
              </div>

              <div className="bg-[#1A2E2E]/80 border border-[#00A896] rounded-xl p-5 text-center shadow-lg shadow-[#00A896]/10">
                <div className="text-xs font-bold text-[#00A896] uppercase tracking-wider mb-2">
                  02. Blockchain
                </div>
                <div className="text-base font-semibold text-white">Identity Locked</div>
              </div>

              <div className="bg-[#1A2E2E]/80 border border-[#2D4A4A] rounded-xl p-5 text-center">
                <div className="text-xs font-bold text-[#00A896] uppercase tracking-wider mb-2">
                  03. ZK Circuit
                </div>
                <div className="text-base font-semibold text-white">Groth16 Proof</div>
              </div>

              <div className="bg-[#1A2E2E]/80 border border-[#00A896] rounded-xl p-5 text-center shadow-lg shadow-[#00A896]/10">
                <div className="text-xs font-bold text-[#00A896] uppercase tracking-wider mb-2">
                  04. Move Contract
                </div>
                <div className="text-base font-semibold text-white">Proof Verified</div>
              </div>
            </div>

            <div className="bg-[#E74C3C]/10 border-l-4 border-[#E74C3C] p-4 rounded-r-xl mt-6">
              <p className="text-sm text-[#E0E8E8]">
                <strong className="text-[#E74C3C]">Recovery Safe:</strong> Even if iWallet infrastructure goes offline, users can recover funds locally—no trust required.
              </p>
            </div>
          </div>
        )}

        {/* Slide 6: Tech Stack */}
        {currentSlide === 5 && (
          <div className="w-full animate-fadeIn">
            <div className="text-xs font-bold uppercase tracking-widest text-[#00A896] mb-2">
              Technology Stack
            </div>
            <h2 className="text-3xl sm:text-4xl font-bold text-[#4DA2A5] mb-4">
              Built Different. At Every Layer.
            </h2>
            <p className="text-lg text-[#A0C0C0] max-w-3xl mb-8">
              We designed the infrastructure from the ground up to securely map to agent-grade execution.
            </p>
            <div className="grid grid-cols-1 md:grid-cols-2 gap-6">
              <div className="bg-[#1A2E2E]/60 border border-[#2D4A4A] rounded-xl p-6">
                <h4 className="text-lg font-bold text-[#00A896] mb-2">
                  ZK Proofs (Groth16 BN254)
                </h4>
                <p className="text-sm text-[#A0C0C0] leading-relaxed">
                  Mathematically unforgeable. Every execution is proven every time.
                </p>
              </div>

              <div className="bg-[#1A2E2E]/60 border border-[#2D4A4A] rounded-xl p-6">
                <h4 className="text-lg font-bold text-[#00A896] mb-2">
                  Atomic PTB Gas Abstraction
                </h4>
                <p className="text-sm text-[#A0C0C0] leading-relaxed">
                  Withdraw &rarr; swap &rarr; re-deposit. Executed in one transaction with zero friction.
                </p>
              </div>

              <div className="bg-[#1A2E2E]/60 border border-[#2D4A4A] rounded-xl p-6">
                <h4 className="text-lg font-bold text-[#00A896] mb-2">
                  Intent Replay-Safe Binding
                </h4>
                <p className="text-sm text-[#A0C0C0] leading-relaxed">
                  Parameters are hashed directly as circuit inputs, making tampering mathematically impossible.
                </p>
              </div>

              <div className="bg-[#1A2E2E]/60 border border-[#2D4A4A] rounded-xl p-6">
                <h4 className="text-lg font-bold text-[#00A896] mb-2">
                  Sovereign Client-Side Genesis
                </h4>
                <p className="text-sm text-[#A0C0C0] leading-relaxed">
                  The witness is generated natively in your browser. Only you hold it.
                </p>
              </div>
            </div>
          </div>
        )}

        {/* Slide 7: Sui Synergy */}
        {currentSlide === 6 && (
          <div className="w-full animate-fadeIn">
            <div className="text-xs font-bold uppercase tracking-widest text-[#00A896] mb-2">
              Ecosystem Fit
            </div>
            <h2 className="text-3xl sm:text-4xl font-bold text-[#4DA2A5] mb-4">
              Why Sui? The Native Execution Layer
            </h2>
            <p className="text-lg text-[#A0C0C0] max-w-3xl mb-8">
              Sui is the only chain fast and safe enough for autonomous agents. Its object model and sub-second finality map directly to agent needs.
            </p>
            <div className="grid grid-cols-1 md:grid-cols-2 gap-6">
              <div className="bg-[#1A2E2E]/60 border border-[#2D4A4A] rounded-xl p-6">
                <h4 className="text-lg font-bold text-[#00A896] mb-2">
                  Object Model Mapping
                </h4>
                <p className="text-sm text-[#A0C0C0] leading-relaxed">
                  <code className="bg-[#0F1717] text-[#4DA2A5] px-1.5 py-0.5 rounded font-mono text-xs">AgentObject</code> and <code className="bg-[#0F1717] text-[#4DA2A5] px-1.5 py-0.5 rounded font-mono text-xs">MandateObject</code> architecture maps perfectly to scoped AI permissions.
                </p>
              </div>

              <div className="bg-[#1A2E2E]/60 border border-[#2D4A4A] rounded-xl p-6">
                <h4 className="text-lg font-bold text-[#00A896] mb-2">
                  Native ZK Verification
                </h4>
                <p className="text-sm text-[#A0C0C0] leading-relaxed">
                  <code className="bg-[#0F1717] text-[#4DA2A5] px-1.5 py-0.5 rounded font-mono text-xs">sui::groth16</code> provides native zero-knowledge proof verification on-chain. No bridges, no compromises.
                </p>
              </div>

              <div className="bg-[#1A2E2E]/60 border border-[#2D4A4A] rounded-xl p-6">
                <h4 className="text-lg font-bold text-[#00A896] mb-2">
                  DeepBook V3
                </h4>
                <p className="text-sm text-[#A0C0C0] leading-relaxed">
                  Institutional-grade central limit order book liquidity that AI agents can access safely and autonomously.
                </p>
              </div>

              <div className="bg-[#1A2E2E]/60 border border-[#2D4A4A] rounded-xl p-6">
                <h4 className="text-lg font-bold text-[#00A896] mb-2">
                  Walrus Storage
                </h4>
                <p className="text-sm text-[#A0C0C0] leading-relaxed">
                  Decentralized storage layer used for verifiable, on-chain AI decision logs and immutable audit trails.
                </p>
              </div>
            </div>
          </div>
        )}

        {/* Slide 8: Market Opportunity */}
        {currentSlide === 7 && (
          <div className="w-full animate-fadeIn">
            <div className="text-xs font-bold uppercase tracking-widest text-[#00A896] mb-2">
              Market Opportunity
            </div>
            <h2 className="text-3xl sm:text-4xl font-bold text-[#4DA2A5] mb-4">
              The market already exists. It just has no safe on-ramp.
            </h2>
            <p className="text-lg text-[#A0C0C0] max-w-3xl mb-8">
              The people who need this most don't use DeFi yet. That is the point.
            </p>
            <div className="grid grid-cols-1 md:grid-cols-2 gap-6">
              <div className="bg-[#1A2E2E]/60 border border-[#2D4A4A] rounded-xl p-6">
                <h4 className="text-xl font-extrabold text-[#00A896] mb-2">
                  $663B Global TAM
                </h4>
                <p className="text-sm text-[#A0C0C0] leading-relaxed">
                  AI agent software and autonomous finance market projected by 2030 (CAGR 45.8%).
                </p>
              </div>

              <div className="bg-[#1A2E2E]/60 border border-[#2D4A4A] rounded-xl p-6">
                <h4 className="text-xl font-extrabold text-[#00A896] mb-2">
                  6.4M Crypto-Active Adults in Nigeria
                </h4>
                <p className="text-sm text-[#A0C0C0] leading-relaxed">
                  Ranked #1 globally for P2P crypto volume relative to GDP. Users are active, but platforms create custody risk.
                </p>
              </div>

              <div className="bg-[#1A2E2E]/60 border border-[#2D4A4A] rounded-xl p-6">
                <h4 className="text-xl font-extrabold text-[#00A896] mb-2">
                  $45B Annual Remittances
                </h4>
                <p className="text-sm text-[#A0C0C0] leading-relaxed">
                  Remittances into Africa represent the clearest AI agent use-case: set a policy once, let the agent execute recurring transfers.
                </p>
              </div>

              <div className="bg-[#1A2E2E]/60 border border-[#2D4A4A] rounded-xl p-6">
                <h4 className="text-xl font-extrabold text-[#00A896] mb-2">
                  2M+ Sui Monthly Wallets
                </h4>
                <p className="text-sm text-[#A0C0C0] leading-relaxed">
                  Sui's fast-growing ecosystem is the beachhead. No production-ready non-custodial agent wallet exists on it yet.
                </p>
              </div>
            </div>
          </div>
        )}

        {/* Slide 9: Business Model */}
        {currentSlide === 8 && (
          <div className="w-full animate-fadeIn">
            <div className="text-xs font-bold uppercase tracking-widest text-[#00A896] mb-2">
              Business Model
            </div>
            <h2 className="text-3xl sm:text-4xl font-bold text-[#4DA2A5] mb-4">
              Protocol Fees That Scale
            </h2>
            <p className="text-lg text-[#A0C0C0] max-w-3xl mb-8">
              Our revenue grows linearly with every autonomous agent trade executed across the network.
            </p>
            <div className="grid grid-cols-1 md:grid-cols-2 gap-6">
              <div className="bg-[#1A2E2E]/60 border border-[#2D4A4A] rounded-xl p-6">
                <div className="flex items-center justify-between mb-3">
                  <h4 className="text-lg font-bold text-[#00A896]">Proof Fee</h4>
                  <span className="bg-[#27AE60]/20 text-[#2ECC71] px-2 py-0.5 rounded text-xs font-semibold">
                    ~0.05% Core
                  </span>
                </div>
                <p className="text-sm text-[#A0C0C0] leading-relaxed">
                  Micro-fee per ZK proof submitted on-chain. Highly scalable with agent volume.
                </p>
              </div>

              <div className="bg-[#1A2E2E]/60 border border-[#2D4A4A] rounded-xl p-6">
                <div className="flex items-center justify-between mb-3">
                  <h4 className="text-lg font-bold text-[#00A896]">Policy SaaS</h4>
                  <span className="bg-[#2980B9]/20 text-[#3498DB] px-2 py-0.5 rounded text-xs font-semibold">
                    $499-$2k/mo
                  </span>
                </div>
                <p className="text-sm text-[#A0C0C0] leading-relaxed">
                  Custom policy templates and advanced audit trails designed for institutional clients and funds.
                </p>
              </div>

              <div className="bg-[#1A2E2E]/60 border border-[#2D4A4A] rounded-xl p-6">
                <div className="flex items-center justify-between mb-3">
                  <h4 className="text-lg font-bold text-[#00A896]">SDK Licensing</h4>
                  <span className="bg-[#2980B9]/20 text-[#3498DB] px-2 py-0.5 rounded text-xs font-semibold">
                    $0.001/call
                  </span>
                </div>
                <p className="text-sm text-[#A0C0C0] leading-relaxed">
                  Integration support for LangChain, AutoGPT, and other agent frameworks via per-seat or volume tiers.
                </p>
              </div>

              <div className="bg-[#1A2E2E]/60 border border-[#2D4A4A] rounded-xl p-6">
                <div className="flex items-center justify-between mb-3">
                  <h4 className="text-lg font-bold text-[#00A896]">Gas Station</h4>
                  <span className="bg-[#27AE60]/20 text-[#2ECC71] px-2 py-0.5 rounded text-xs font-semibold">
                    ~0.02% spread
                  </span>
                </div>
                <p className="text-sm text-[#A0C0C0] leading-relaxed">
                  iWallet operates the canonical Gas Station on Sui, earning a steady spread on transaction fees.
                </p>
              </div>
            </div>
          </div>
        )}

        {/* Slide 10: Team / Company */}
        {currentSlide === 9 && (
          <div className="w-full animate-fadeIn">
            <div className="text-xs font-bold uppercase tracking-widest text-[#00A896] mb-2">
              Company
            </div>
            <h2 className="text-3xl sm:text-4xl font-bold text-[#4DA2A5] mb-2">
              Built by Neslabs
            </h2>
            <p className="text-[#00A896] font-semibold text-lg mb-1">
              Field: Web3 & Artificial Intelligence
            </p>
            <p className="text-[#7A9A9A] text-sm mb-4">HQ: Lagos, Nigeria</p>
            <p className="text-base text-[#A0C0C0] max-w-3xl mb-8">
              iWallet is engineered by Neslabs, focusing on protocol integration, robust security, and the future of autonomous finance.
            </p>
            <div className="grid grid-cols-1 md:grid-cols-2 gap-6">
              <div className="bg-[#1A2E2E]/60 border border-[#2D4A4A] rounded-xl p-6">
                <h4 className="text-lg font-bold text-[#00A896] mb-2">
                  Protocol & ZK Engineering
                </h4>
                <p className="text-sm text-[#A0C0C0] leading-relaxed">
                  Specializing in Groth16 zero-knowledge proofs and secure Move smart contracts on the Sui network.
                </p>
              </div>

              <div className="bg-[#1A2E2E]/60 border border-[#2D4A4A] rounded-xl p-6">
                <h4 className="text-lg font-bold text-[#00A896] mb-2">
                  Agentic Infrastructure
                </h4>
                <p className="text-sm text-[#A0C0C0] leading-relaxed">
                  Building the critical missing authorization layer for AI agents to interact with DeFi safely and securely.
                </p>
              </div>
            </div>
          </div>
        )}

        {/* Slide 11: Roadmap */}
        {currentSlide === 10 && (
          <div className="w-full animate-fadeIn">
            <div className="flex gap-4 mb-6">
              <img
                src="https://api.dicebear.com/7.x/identicon/svg?seed=rocket"
                alt="Rocket"
                className="w-12 h-12 rounded-xl border-2 border-[#4DA2A5] bg-[#1A2E2E] p-1.5"
              />
              <img
                src="https://api.dicebear.com/7.x/identicon/svg?seed=map"
                alt="Roadmap"
                className="w-12 h-12 rounded-xl border-2 border-[#4DA2A5] bg-[#1A2E2E] p-1.5"
              />
              <img
                src="https://api.dicebear.com/7.x/identicon/svg?seed=future"
                alt="Future"
                className="w-12 h-12 rounded-xl border-2 border-[#4DA2A5] bg-[#1A2E2E] p-1.5"
              />
            </div>
            <div className="text-xs font-bold uppercase tracking-widest text-[#00A896] mb-2">
              Roadmap
            </div>
            <h2 className="text-3xl sm:text-4xl font-bold text-[#4DA2A5] mb-6">
              What's Next for iWallet
            </h2>

            <div className="space-y-4 max-w-4xl mb-8">
              <div className="flex items-start gap-4 p-4 rounded-xl bg-[#1A2E2E]/60 border border-[#2D4A4A]">
                <div className="w-8 h-8 rounded-full bg-[#4DA2A5] text-white flex items-center justify-center font-bold text-sm flex-shrink-0">
                  1
                </div>
                <div>
                  <h4 className="text-base font-bold text-white mb-1">TEE Integration</h4>
                  <p className="text-sm text-[#A0C0C0]">
                    Trusted execution environment for the agent witness—hardware-level isolation for the signing key.
                  </p>
                </div>
              </div>

              <div className="flex items-start gap-4 p-4 rounded-xl bg-[#1A2E2E]/60 border border-[#2D4A4A]">
                <div className="w-8 h-8 rounded-full bg-[#4DA2A5] text-white flex items-center justify-center font-bold text-sm flex-shrink-0">
                  2
                </div>
                <div>
                  <h4 className="text-base font-bold text-white mb-1">Public SDK Support</h4>
                  <p className="text-sm text-[#A0C0C0]">
                    Allowing any developer to integrate iWallet's authorization layer natively into their own agent stack.
                  </p>
                </div>
              </div>

              <div className="flex items-start gap-4 p-4 rounded-xl bg-[#1A2E2E]/60 border border-[#2D4A4A]">
                <div className="w-8 h-8 rounded-full bg-[#4DA2A5] text-white flex items-center justify-center font-bold text-sm flex-shrink-0">
                  3
                </div>
                <div>
                  <h4 className="text-base font-bold text-white mb-1">Native Mobile Support</h4>
                  <p className="text-sm text-[#A0C0C0]">
                    Enabling users to create, monitor, and revoke agent mandates entirely from their smartphones.
                  </p>
                </div>
              </div>

              <div className="flex items-start gap-4 p-4 rounded-xl bg-[#1A2E2E]/60 border border-[#2D4A4A]">
                <div className="w-8 h-8 rounded-full bg-[#4DA2A5] text-white flex items-center justify-center font-bold text-sm flex-shrink-0">
                  4
                </div>
                <div>
                  <h4 className="text-base font-bold text-white mb-1">Cross-dApp Signing</h4>
                  <p className="text-sm text-[#A0C0C0]">
                    Expanding support to sign transactions on any Sui dApp or smart contract, not just iWallet's interface.
                  </p>
                </div>
              </div>
            </div>

            <div className="text-center w-full">
              <a
                href="https://iwallet.neslabs.io"
                target="_blank"
                rel="noopener noreferrer"
                className="inline-block text-[#00A896] hover:text-[#4DA2A5] text-lg font-semibold underline underline-offset-4 transition-colors"
              >
                iwallet.neslabs.io &rarr;
              </a>
            </div>
          </div>
        )}
      </main>

      {/* Bottom Control Bar / Pagination dots */}
      <footer className="absolute bottom-0 left-0 right-0 z-50 flex items-center justify-between px-6 py-4 bg-[#0F1717]/90 border-t border-[#1E3030]">
        <div className="flex items-center gap-1.5 overflow-x-auto py-1">
          {Array.from({ length: totalSlides }).map((_, index) => (
            <button
              key={index}
              onClick={() => setCurrentSlide(index)}
              className={`h-2 rounded-full transition-all ${
                index === currentSlide
                  ? "w-8 bg-[#00A896]"
                  : "w-2 bg-[#2D4A4A] hover:bg-[#4DA2A5]"
              }`}
              title={`Go to slide ${index + 1}`}
            />
          ))}
        </div>

        <div className="text-xs text-[#5D7A7A] font-mono">
          Slide {currentSlide + 1} of {totalSlides}
        </div>
      </footer>
    </div>
  );
}
