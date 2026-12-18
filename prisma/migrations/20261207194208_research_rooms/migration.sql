-- CreateTable
CREATE TABLE "ResearchRoom" (
    "id" TEXT NOT NULL,
    "workspaceId" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "description" TEXT,
    "createdById" TEXT NOT NULL,
    "archivedAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "ResearchRoom_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "ResearchRoomMember" (
    "id" TEXT NOT NULL,
    "roomId" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "role" TEXT NOT NULL DEFAULT 'MEMBER',
    "addedById" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "ResearchRoomMember_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "ResearchRoomVenture" (
    "id" TEXT NOT NULL,
    "roomId" TEXT NOT NULL,
    "ventureId" TEXT NOT NULL,
    "addedById" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "ResearchRoomVenture_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "ResearchRoomMessage" (
    "id" TEXT NOT NULL,
    "roomId" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "body" TEXT NOT NULL,
    "ventureId" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "ResearchRoomMessage_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "ResearchAssignment" (
    "id" TEXT NOT NULL,
    "roomId" TEXT NOT NULL,
    "title" TEXT NOT NULL,
    "detail" TEXT,
    "ventureId" TEXT,
    "reportId" TEXT,
    "assigneeId" TEXT,
    "createdById" TEXT NOT NULL,
    "status" TEXT NOT NULL DEFAULT 'OPEN',
    "dueAt" TIMESTAMP(3),
    "resolutionNote" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "ResearchAssignment_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "ResearchRoom_workspaceId_archivedAt_idx" ON "ResearchRoom"("workspaceId", "archivedAt");

-- CreateIndex
CREATE INDEX "ResearchRoomMember_userId_idx" ON "ResearchRoomMember"("userId");

-- CreateIndex
CREATE UNIQUE INDEX "ResearchRoomMember_roomId_userId_key" ON "ResearchRoomMember"("roomId", "userId");

-- CreateIndex
CREATE UNIQUE INDEX "ResearchRoomVenture_roomId_ventureId_key" ON "ResearchRoomVenture"("roomId", "ventureId");

-- CreateIndex
CREATE INDEX "ResearchRoomMessage_roomId_createdAt_idx" ON "ResearchRoomMessage"("roomId", "createdAt");

-- CreateIndex
CREATE INDEX "ResearchAssignment_roomId_status_idx" ON "ResearchAssignment"("roomId", "status");

-- CreateIndex
CREATE INDEX "ResearchAssignment_assigneeId_status_idx" ON "ResearchAssignment"("assigneeId", "status");

-- AddForeignKey
ALTER TABLE "ResearchRoom" ADD CONSTRAINT "ResearchRoom_workspaceId_fkey" FOREIGN KEY ("workspaceId") REFERENCES "Workspace"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ResearchRoomMember" ADD CONSTRAINT "ResearchRoomMember_roomId_fkey" FOREIGN KEY ("roomId") REFERENCES "ResearchRoom"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ResearchRoomMember" ADD CONSTRAINT "ResearchRoomMember_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ResearchRoomVenture" ADD CONSTRAINT "ResearchRoomVenture_roomId_fkey" FOREIGN KEY ("roomId") REFERENCES "ResearchRoom"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ResearchRoomVenture" ADD CONSTRAINT "ResearchRoomVenture_ventureId_fkey" FOREIGN KEY ("ventureId") REFERENCES "Venture"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ResearchRoomMessage" ADD CONSTRAINT "ResearchRoomMessage_roomId_fkey" FOREIGN KEY ("roomId") REFERENCES "ResearchRoom"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ResearchRoomMessage" ADD CONSTRAINT "ResearchRoomMessage_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ResearchAssignment" ADD CONSTRAINT "ResearchAssignment_roomId_fkey" FOREIGN KEY ("roomId") REFERENCES "ResearchRoom"("id") ON DELETE CASCADE ON UPDATE CASCADE;
