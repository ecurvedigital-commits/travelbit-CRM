-- A quotation's code is shared by all its versions (v1, v2 …); uniqueness is per (code, version).
-- Before this, saving a second version (Revise, AI tiers) failed with a unique violation on "code".
DROP INDEX IF EXISTS "Quotation_code_key";
CREATE UNIQUE INDEX "Quotation_code_version_key" ON "Quotation"("code", "version");
