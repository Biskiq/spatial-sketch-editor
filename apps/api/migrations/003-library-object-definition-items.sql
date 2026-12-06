-- T5 assembly reuse — the `object-definition` kind in My Objects.
--
-- Additive: the kind CHECK gains `object-definition` and the per-kind field
-- CHECK admits such a row, which carries no recipe hash and no thumbnail
-- derivative. Every existing form, material and group row still satisfies both
-- constraints unchanged, and the runner applies this file once, so re-running
-- migrations is a no-op.

ALTER TABLE form_library_items
    DROP CONSTRAINT IF EXISTS form_library_items_kind_check;

ALTER TABLE form_library_items
    ADD CONSTRAINT form_library_items_kind_check
    CHECK (kind = ANY (ARRAY['form'::text, 'material'::text, 'group'::text, 'object-definition'::text]));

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
        OR (
            kind = 'object-definition'::text
            AND recipe_hash IS NULL
            AND thumbnail_key IS NULL
            AND thumbnail_hash IS NULL
            AND thumbnail_recipe_key IS NULL
            AND thumbnail_byte_size IS NULL
        )
    );
