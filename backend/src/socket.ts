// src/socket.ts
import { Server } from "socket.io";
import * as fs from "fs";

let io: Server | null = null;

function logToFile(msg: string) {
  fs.appendFileSync("/tmp/socket_debug.log", new Date().toISOString() + " " + msg + "\n");
}

export function initSocket(server: any) {
  io = new Server(server, {
    cors: { origin: "*" }, // or your frontend origin, e.g. "http://localhost:3000"
  });
  io.on("connection", (socket) => {
    logToFile(`[Socket] Client connected: ${socket.id}`);
    socket.on("join", (room: string) => {
      logToFile(`[Socket] Client ${socket.id} joined room: ${room}`);
      socket.join(room);
    });
    socket.on("disconnect", () => {
      logToFile(`[Socket] Client disconnected: ${socket.id}`);
    });
  });
  return io;
}

export function emitAgentEvent(room: string, ev: unknown) {
  logToFile(`[Socket] Emitting to room ${room}: ${JSON.stringify(ev)}`);
  io?.to(room).emit("agent:event", ev);
}
