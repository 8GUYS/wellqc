-- CreateTable Organization (Company Workspaces)
CREATE TABLE IF NOT EXISTS "Organization" (
    "id" TEXT NOT NULL,
    "name" VARCHAR(150) NOT NULL,
    "slug" VARCHAR(150) NOT NULL,
    "planTier" VARCHAR(50) NOT NULL DEFAULT 'PRO',
    "maxSeats" INTEGER NOT NULL DEFAULT 10,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "Organization_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX IF NOT EXISTS "Organization_name_key" ON "Organization"("name");
CREATE UNIQUE INDEX IF NOT EXISTS "Organization_slug_key" ON "Organization"("slug");

-- Ensure ClientInvite exists for environments managed solely by Prisma
CREATE TABLE IF NOT EXISTS "ClientInvite" (
    "id" TEXT NOT NULL,
    "token" VARCHAR(128) NOT NULL,
    "email" VARCHAR(255) NOT NULL,
    "company" VARCHAR(150) NOT NULL,
    "contactName" VARCHAR(120),
    "planTier" VARCHAR(50) NOT NULL DEFAULT 'PRO',
    "maxSeats" INTEGER NOT NULL DEFAULT 1,
    "status" VARCHAR(20) NOT NULL DEFAULT 'PENDING',
    "expiresAt" TIMESTAMP(3) NOT NULL,
    "acceptedAt" TIMESTAMP(3),
    "createdById" TEXT,
    "organizationId" TEXT,
    "leadId" TEXT,
    "notes" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "ClientInvite_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX IF NOT EXISTS "ClientInvite_token_key" ON "ClientInvite"("token");
CREATE INDEX IF NOT EXISTS "ClientInvite_email_idx" ON "ClientInvite"("email");
CREATE INDEX IF NOT EXISTS "ClientInvite_status_idx" ON "ClientInvite"("status");

-- AlterTable User, Well, CustomAlias, ClientInvite
ALTER TABLE "User" ADD COLUMN IF NOT EXISTS "organizationId" TEXT;
ALTER TABLE "User" ADD COLUMN IF NOT EXISTS "orgRole" VARCHAR(30) DEFAULT 'MEMBER';
CREATE INDEX IF NOT EXISTS "User_organizationId_idx" ON "User"("organizationId");

ALTER TABLE "Well" ADD COLUMN IF NOT EXISTS "organizationId" TEXT;
CREATE INDEX IF NOT EXISTS "Well_organizationId_idx" ON "Well"("organizationId");

ALTER TABLE "CustomAlias" ADD COLUMN IF NOT EXISTS "organizationId" TEXT;
CREATE INDEX IF NOT EXISTS "CustomAlias_organizationId_idx" ON "CustomAlias"("organizationId");

ALTER TABLE "ClientInvite" ADD COLUMN IF NOT EXISTS "organizationId" TEXT;
CREATE INDEX IF NOT EXISTS "ClientInvite_organizationId_idx" ON "ClientInvite"("organizationId");

-- Foreign Keys (idempotent)
DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'User_organizationId_fkey') THEN
    ALTER TABLE "User" ADD CONSTRAINT "User_organizationId_fkey" FOREIGN KEY ("organizationId") REFERENCES "Organization"("id") ON DELETE SET NULL ON UPDATE CASCADE;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'Well_organizationId_fkey') THEN
    ALTER TABLE "Well" ADD CONSTRAINT "Well_organizationId_fkey" FOREIGN KEY ("organizationId") REFERENCES "Organization"("id") ON DELETE SET NULL ON UPDATE CASCADE;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'CustomAlias_organizationId_fkey') THEN
    ALTER TABLE "CustomAlias" ADD CONSTRAINT "CustomAlias_organizationId_fkey" FOREIGN KEY ("organizationId") REFERENCES "Organization"("id") ON DELETE SET NULL ON UPDATE CASCADE;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'ClientInvite_organizationId_fkey') THEN
    ALTER TABLE "ClientInvite" ADD CONSTRAINT "ClientInvite_organizationId_fkey" FOREIGN KEY ("organizationId") REFERENCES "Organization"("id") ON DELETE SET NULL ON UPDATE CASCADE;
  END IF;
END
$$;

-- Grant permissions to wellqc_api application role if present
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'wellqc_api') THEN
    GRANT SELECT, INSERT, UPDATE, DELETE ON "Organization" TO wellqc_api;
    GRANT SELECT, INSERT, UPDATE, DELETE ON "ClientInvite" TO wellqc_api;
  END IF;
END
$$;
