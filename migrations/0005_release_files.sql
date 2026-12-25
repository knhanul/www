-- 대표 다운로드. 관리자가 직접 고른 파일만 표시하고, 고르지 않으면 파일 종류로 정한다 (src/lib/release-name.ts)
ALTER TABLE release_files ADD COLUMN is_primary boolean NOT NULL DEFAULT false;
CREATE UNIQUE INDEX release_files_primary ON release_files (release_id) WHERE is_primary;
-- 원본 보관소(RELEASE_ARCHIVE_DIR, 운영에서는 NAS) 안의 상대 경로. 보관소를 쓰지 않으면 비어 있다
ALTER TABLE release_files ADD COLUMN archive_path text;
