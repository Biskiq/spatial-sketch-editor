-- T2 D8e — the `group` kind in My Objects.
--
-- Additive: the kind CHECK gains `group` and the per-kind field CHECK admits a
-- group row, which carries no recipe hash and no thumbnail derivative. Every
-- existing form and material row still satisfies both constraints unchanged, and
-- the runner applies this file once, so re-running migrations is a no-op.

ALTER TABLE form_library_items
    DROP CONSTRAINT IF EXISTS form_library_items_kind_check;

ALTER TABLE form_library_items
    ADD CONSTRAINT form_library_items_kind_check
    CHECK (kind = ANY (ARRAY['form'::text, 'material'::text, 'group'::text]));

ALTER TABLE form_library_items
    DROP CONSTRAINT IF EXISTS form_library_items_material_fields_check;

ALTER TABLE form_library_items
    ADD CONSTRAINT form_library_items_material_fields_check
    CHECK (
        (kind = 'material'::text AND recipe_hash IS NOT NULL)
        OR (
            kind = 'form'::text
            AND recipe_hash IS NULL
            AND thumbnail_key IS NULL
            AND thumbnail_hash IS NULL
            AND thumbnail_recipe_key IS NULL
            AND thumbnail_byte_size IS NULL
        )
        OR (
            kind = 'group'::text
            AND recipe_hash IS NULL
            AND thumbnail_key IS NULL
            AND thumbnail_hash IS NULL
            AND thumbnail_recipe_key IS NULL
            AND thumbnail_byte_size IS NULL
        )
    );
