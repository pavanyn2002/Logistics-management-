-- Task L46: the gig-worker and help desk periods are no longer held to the law in code, so a change to them needs a
-- second person. New installs get "gig" and "helpdesk" in approvals.settingKeys from the defaults; an install that
-- saved its own list gets them added here, unless it chose to guard no settings group at all (an empty list).
UPDATE "Setting"
SET "value" = jsonb_set(
  "value",
  '{settingKeys}',
  ("value" -> 'settingKeys') || (
    SELECT COALESCE(jsonb_agg(k), '[]'::jsonb)
    FROM jsonb_array_elements_text('["gig", "helpdesk"]'::jsonb) AS t(k)
    WHERE NOT (("value" -> 'settingKeys') ? k)
  )
),
"updatedAt" = CURRENT_TIMESTAMP
WHERE "key" = 'approvals'
  AND jsonb_typeof("value" -> 'settingKeys') = 'array'
  AND jsonb_array_length("value" -> 'settingKeys') > 0;
