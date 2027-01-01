-- Structured location details for SMS messages (coordinates, altitude, address).
-- The existing messages.location column keeps the human-readable label.

ALTER TABLE messages ADD COLUMN location_details TEXT;
