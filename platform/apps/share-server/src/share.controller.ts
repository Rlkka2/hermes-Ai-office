import { Body, Controller, Delete, Get, Headers, Ip, Param, ParseUUIDPipe, Post, Put, StreamableFile, UploadedFile, UseInterceptors } from "@nestjs/common";
import { FileInterceptor } from "@nestjs/platform-express";
import { memoryStorage } from "multer";
import { ShareService } from "./share.service";

@Controller("api/v1/share")
export class ShareController {
  constructor(private readonly share: ShareService) {}

  @Post("access-requests")
  requestAccess(@Ip() ip: string | undefined, @Body() body: unknown) {
    return this.share.requestPublishAccess(body, ip ?? null);
  }

  @Post("access-requests/:requestId/claim")
  claimAccess(@Param("requestId", new ParseUUIDPipe()) requestId: string, @Headers("x-request-claim-token") claimToken: string | undefined) {
    return this.share.claimPublishAccess(requestId, claimToken ?? "");
  }

  @Get("admin/access-requests")
  listAccessRequests(@Headers("x-share-admin-token") adminToken: string | undefined) {
    this.share.assertAdmin(adminToken);
    return this.share.listAccessRequests();
  }

  @Post("admin/access-requests/:requestId/approve")
  approveAccessRequest(@Headers("x-share-admin-token") adminToken: string | undefined, @Param("requestId", new ParseUUIDPipe()) requestId: string) {
    this.share.assertAdmin(adminToken);
    return this.share.reviewAccessRequest(requestId, true);
  }

  @Post("admin/access-requests/:requestId/reject")
  rejectAccessRequest(@Headers("x-share-admin-token") adminToken: string | undefined, @Param("requestId", new ParseUUIDPipe()) requestId: string) {
    this.share.assertAdmin(adminToken);
    return this.share.reviewAccessRequest(requestId, false);
  }

  @Get("admin/publisher-tokens")
  listPublisherTokens(@Headers("x-share-admin-token") adminToken: string | undefined) {
    this.share.assertAdmin(adminToken);
    return this.share.listPublishTokens();
  }

  @Post("admin/publisher-tokens/:tokenId/revoke")
  revokePublisherToken(@Headers("x-share-admin-token") adminToken: string | undefined, @Param("tokenId", new ParseUUIDPipe()) tokenId: string) {
    this.share.assertAdmin(adminToken);
    return this.share.revokePublishToken(tokenId);
  }

  @Post("publisher/rooms")
  createPublisherRoom(@Headers("authorization") authorization: string | undefined, @Body() body: unknown) {
    return this.share.createPublisherRoom(this.bearer(authorization), body);
  }

  @Put("publisher/rooms/:roomId/status")
  setPublisherRoomStatus(@Param("roomId", new ParseUUIDPipe()) roomId: string, @Headers("authorization") authorization: string | undefined, @Body() body: { enabled?: boolean }) {
    return this.share.setPublisherRoomEnabled(this.bearer(authorization), roomId, body.enabled === true);
  }

  @Get("admin/rooms")
  listRooms(@Headers("x-share-admin-token") adminToken: string | undefined) {
    this.share.assertAdmin(adminToken);
    return this.share.listRooms();
  }

  @Delete("admin/rooms/:roomId")
  deleteRoom(@Headers("x-share-admin-token") adminToken: string | undefined, @Param("roomId", new ParseUUIDPipe()) roomId: string) {
    this.share.assertAdmin(adminToken);
    return this.share.deleteRoom(roomId);
  }

  @Get("rooms/:roomId")
  room(@Param("roomId", new ParseUUIDPipe()) roomId: string) { return this.share.publicRoom(roomId); }

  @Post("rooms/:roomId/viewer-session")
  viewerSession(@Param("roomId", new ParseUUIDPipe()) roomId: string) { return this.share.issueViewerSession(roomId); }

  @Get("rooms/:roomId/snapshot")
  snapshot(@Param("roomId", new ParseUUIDPipe()) roomId: string, @Headers("authorization") authorization: string | undefined) {
    return this.share.snapshot(roomId, this.bearer(authorization));
  }

  @Get("rooms/:roomId/assets/:assetId")
  async asset(@Param("roomId", new ParseUUIDPipe()) roomId: string, @Param("assetId") assetId: string) {
    const asset = await this.share.readAsset(roomId, assetId);
    return new StreamableFile(asset.buffer, { type: asset.mimeType, disposition: `inline; filename="${asset.fileName}"` });
  }

  @Put("publisher/rooms/:roomId/package")
  @UseInterceptors(FileInterceptor("file", { storage: memoryStorage(), limits: { fileSize: 40 * 1024 * 1024 } }))
  uploadPackage(
    @Param("roomId", new ParseUUIDPipe()) roomId: string,
    @Headers("authorization") authorization: string | undefined,
    @UploadedFile() file: Express.Multer.File,
  ) {
    return this.share.uploadPackage(roomId, this.bearer(authorization), file?.buffer ?? Buffer.alloc(0));
  }

  private bearer(value: string | undefined) { return value?.startsWith("Bearer ") ? value.slice(7) : ""; }
}
