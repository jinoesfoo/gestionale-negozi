DROP INDEX "twoFactor_userId_idx";--> statement-breakpoint
CREATE UNIQUE INDEX "twoFactor_userId_unique" ON "twoFactor" USING btree ("userId");