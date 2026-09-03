-- Run this in Supabase Dashboard > SQL Editor.
-- The old policy recursively queried public.admins from its own policy.
do $$
declare
	policy_record record;
begin
	for policy_record in
		select policyname
		from pg_policies
		where schemaname = 'public' and tablename = 'admins'
	loop
		execute format('drop policy if exists %I on public.admins', policy_record.policyname);
	end loop;
end
$$;

create policy "Admins can read their own record"
on public.admins
for select
to authenticated
using (id = auth.uid());