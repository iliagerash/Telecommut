-- A banned account: sign-in is refused, its resumes are hidden from employers, its jobs go back to the approval queue.
ALTER TABLE auth_users ADD COLUMN banned_at integer;
