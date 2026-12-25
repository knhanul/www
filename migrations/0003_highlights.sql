-- 서비스마다 보여 줄 대표 콘텐츠. 한 줄에 하나씩 ‘제목 | 설명 | 주소(선택)’
ALTER TABLE items ADD COLUMN highlights text NOT NULL DEFAULT '';
