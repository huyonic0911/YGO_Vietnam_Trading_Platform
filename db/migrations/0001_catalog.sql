-- Catalog YGO (nguồn: YGOJSON). Kích thước thực tế khi viết: ~14,6k card, ~16k ảnh/passcode, ~3,3k set,
-- ~400k dòng printing (card x set x locale x edition).
CREATE EXTENSION IF NOT EXISTS vector;
CREATE EXTENSION IF NOT EXISTS pg_trgm;
CREATE EXTENSION IF NOT EXISTS unaccent;

-- unaccent() không IMMUTABLE nên không dùng trực tiếp trong index; bọc lại (cách làm chuẩn).
CREATE OR REPLACE FUNCTION ygo_norm(text) RETURNS text
    LANGUAGE sql IMMUTABLE PARALLEL SAFE STRICT
    AS $$ SELECT lower(public.unaccent('public.unaccent'::regdictionary, $1)) $$;

CREATE TABLE cards (
    id                  uuid PRIMARY KEY,            -- UUID của YGOJSON
    card_type           text NOT NULL CHECK (card_type IN ('monster', 'spell', 'trap', 'skill', 'token')),
    subcategory         text,                        -- spell/trap: continuous, quickplay, field, ...
    attribute           text,
    monster_type        text,                        -- "type" của YGOJSON: dragon, spellcaster, ...
    classifications     text[],
    monster_card_types  text[],
    abilities           text[],
    level               integer,
    rank                integer,
    scale               integer,
    atk                 integer,
    atk_unknown         boolean NOT NULL DEFAULT false,   -- ATK = "?"
    def                 integer,
    def_unknown         boolean NOT NULL DEFAULT false,
    link_arrows         text[],
    passwords           text[] NOT NULL DEFAULT '{}',     -- passcode 8 chữ số (một số card chưa có)
    illegal             boolean,
    "character"         text,
    skill_type          text,
    name_en             text NOT NULL,
    legality            jsonb,
    master_duel         jsonb,
    duel_links          jsonb,
    series              jsonb,
    external_ids        jsonb,
    updated_at          timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX cards_type_idx ON cards (card_type);
CREATE INDEX cards_attribute_idx ON cards (attribute) WHERE attribute IS NOT NULL;
CREATE INDEX cards_level_idx ON cards (level) WHERE level IS NOT NULL;
CREATE INDEX cards_passwords_gin ON cards USING gin (passwords);

CREATE TABLE card_texts (
    card_id         uuid NOT NULL REFERENCES cards (id) ON DELETE CASCADE,
    lang            text NOT NULL,                  -- en, ja, fr, de, it, es, ko, pt, zh-CN, zh-TW
    name            text NOT NULL,
    effect          text,
    pendulum_effect text,
    official        boolean,
    PRIMARY KEY (card_id, lang)
);
-- Tìm theo tên không phân biệt hoa thường/dấu, gõ thiếu vẫn ra (LIKE '%...%', similarity)
CREATE INDEX card_texts_name_trgm ON card_texts USING gin (ygo_norm(name) gin_trgm_ops);

CREATE TABLE card_images (
    id          uuid PRIMARY KEY,
    card_id     uuid NOT NULL REFERENCES cards (id) ON DELETE CASCADE,
    password    text,                               -- mỗi artwork có passcode riêng
    art_url     text,                               -- ảnh artwork cắt sẵn (dùng cho embedding)
    card_url    text
);
CREATE INDEX card_images_card_idx ON card_images (card_id);
CREATE INDEX card_images_password_idx ON card_images (password);

-- Tra cứu nhanh passcode -> card (OCR lớp 1)
CREATE TABLE card_passwords (
    password    text NOT NULL,
    card_id     uuid NOT NULL REFERENCES cards (id) ON DELETE CASCADE,
    image_id    uuid REFERENCES card_images (id) ON DELETE SET NULL,
    PRIMARY KEY (password, card_id)
);
CREATE INDEX card_passwords_card_idx ON card_passwords (card_id);

-- Embedding artwork (bước AI, 2.10). Bảng rỗng cho đến khi chạy pipeline; index HNSW tạo sau khi có dữ liệu.
CREATE TABLE card_embeddings (
    image_id    uuid PRIMARY KEY REFERENCES card_images (id) ON DELETE CASCADE,
    model       text NOT NULL,
    embedding   vector(512) NOT NULL,
    created_at  timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE sets (
    id           uuid PRIMARY KEY,
    name_en      text,
    names        jsonb NOT NULL,                    -- tên theo từng ngôn ngữ
    date         date,
    external_ids jsonb
);
CREATE INDEX sets_name_trgm ON sets USING gin (ygo_norm(coalesce(name_en, '')) gin_trgm_ops);

CREATE TABLE set_locales (
    set_id    uuid NOT NULL REFERENCES sets (id) ON DELETE CASCADE,
    locale    text NOT NULL,                        -- en, jp, na, eu, sp, kr, ...
    language  text,
    prefix    text,                                 -- vd "LOB-EN" ; set code = prefix + suffix
    date      date,
    image     text,
    PRIMARY KEY (set_id, locale)
);

-- Một "printing" = card in trong một set, theo locale, edition (1st/unlimited/limited) và rarity.
-- Giá và biểu đồ giá gắn với printing, KHÔNG gắn với tên card (xem docs/architecture mục 2.5).
CREATE TABLE printings (
    entry_id   uuid NOT NULL,                       -- id của dòng nội dung set trong YGOJSON
    locale     text NOT NULL DEFAULT '',            -- '' = nguồn không ghi locale
    edition    text NOT NULL DEFAULT '',            -- '' = không ghi edition
    set_id     uuid NOT NULL REFERENCES sets (id) ON DELETE CASCADE,
    card_id    uuid NOT NULL REFERENCES cards (id) ON DELETE CASCADE,
    formats    text[],
    suffix     text,
    set_code   text,                                -- prefix + suffix, vd LOB-EN001 (NULL nếu thiếu dữ liệu)
    rarity     text,
    qty        integer,
    replica    boolean,
    PRIMARY KEY (entry_id, locale, edition)
);
CREATE INDEX printings_card_idx ON printings (card_id);
CREATE INDEX printings_set_idx ON printings (set_id);
CREATE INDEX printings_set_code_idx ON printings (set_code) WHERE set_code IS NOT NULL;
CREATE INDEX printings_rarity_idx ON printings (rarity);
