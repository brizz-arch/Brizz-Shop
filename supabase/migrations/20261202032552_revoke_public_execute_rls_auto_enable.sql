-- The event trigger runs with its owner privileges; API roles do not need
-- direct EXECUTE permission on this SECURITY DEFINER event-trigger function.
REVOKE EXECUTE ON FUNCTION public.rls_auto_enable() FROM PUBLIC, anon, authenticated;
