import { ConnectedSocket, MessageBody, OnGatewayConnection, OnGatewayDisconnect, SubscribeMessage, WebSocketGateway, WebSocketServer } from "@nestjs/websockets";
import type { Namespace, Socket } from "socket.io";
import { ShareService } from "./share.service";

@WebSocketGateway({
  namespace: "/share",
  path: "/socket.io",
  cors: { origin: (process.env.SHARE_WEB_ORIGIN ?? "http://127.0.0.1:5174,http://127.0.0.1:3100").split(",") },
  transports: ["websocket", "polling"],
})
export class ShareGateway implements OnGatewayConnection, OnGatewayDisconnect {
  @WebSocketServer() server!: Namespace;

  constructor(private readonly share: ShareService) {}

  async handleConnection(socket: Socket) {
    const roomId = typeof socket.handshake.auth.roomId === "string" ? socket.handshake.auth.roomId : "";
    const token = typeof socket.handshake.auth.token === "string" ? socket.handshake.auth.token : "";
    const role = socket.handshake.auth.role === "publisher" ? "publisher" : "viewer";
    try {
      if (role === "publisher") await this.share.verifyPublisher(roomId, token);
      else if (!this.share.verifyViewerToken(roomId, token)) throw new Error("viewer token invalid");
      socket.data.roomId = roomId; socket.data.role = role;
      if (role === "publisher") socket.data.publishToken = token;
      await socket.join(`room:${roomId}`);
      if (role === "publisher") await this.share.markPublisher(roomId, true);
    } catch { socket.disconnect(true); }
  }

  async handleDisconnect(socket: Socket) {
    const roomId = socket.data.roomId as string | undefined;
    if (!roomId || socket.data.role !== "publisher") return;
    const sockets = await this.server.in(`room:${roomId}`).fetchSockets();
    if (!sockets.some((item) => item.data.role === "publisher")) {
      await this.share.markPublisher(roomId, false).catch(() => undefined);
      this.server.to(`room:${roomId}`).emit("publisher.status", { online: false, occurredAt: new Date().toISOString() });
    }
  }

  @SubscribeMessage("room.state")
  async state(@ConnectedSocket() socket: Socket, @MessageBody() value: unknown) {
    if (socket.data.role !== "publisher") return;
    const roomId = socket.data.roomId as string;
    if (!await this.ensurePublisher(socket, roomId)) return;
    const state = await this.share.applyState(roomId, value);
    this.server.to(`room:${roomId}`).emit("room.state", state);
  }

  @SubscribeMessage("publisher.heartbeat")
  async heartbeat(@ConnectedSocket() socket: Socket) {
    if (socket.data.role !== "publisher") return;
    const roomId = socket.data.roomId as string;
    if (!await this.ensurePublisher(socket, roomId)) return;
    await this.share.markPublisher(roomId, true);
    this.server.to(`room:${roomId}`).emit("publisher.status", { online: true, occurredAt: new Date().toISOString() });
  }

  private async ensurePublisher(socket: Socket, roomId: string) {
    try { await this.share.verifyPublisher(roomId, (socket.data.publishToken as string | undefined) ?? ""); return true; }
    catch { socket.disconnect(true); return false; }
  }
}
