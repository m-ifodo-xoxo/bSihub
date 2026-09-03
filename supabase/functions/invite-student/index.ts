import { createClient } from "https://esm.sh/@supabase/supabase-js@2";

const corsHeaders = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers":
    "authorization, x-client-info, apikey, content-type",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
};

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") {
    return new Response("ok", { status: 200, headers: corsHeaders });
  }

  try {
    const sbUrl = Deno.env.get("SUPABASE_URL");
    const sbServiceKey = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY");
    const sbAnonKey = Deno.env.get("SUPABASE_ANON_KEY");
    const siteUrl = Deno.env.get("SITE_URL");

    if (!sbUrl || !sbServiceKey || !sbAnonKey) {
      return new Response(
        JSON.stringify({
          error: "Missing environment secrets",
          sbUrl: !!sbUrl,
          sbServiceKey: !!sbServiceKey,
          sbAnonKey: !!sbAnonKey,
        }),
        {
          status: 500,
          headers: { ...corsHeaders, "Content-Type": "application/json" },
        },
      );
    }

    const authHeader = req.headers.get("Authorization");
    if (!authHeader) {
      return new Response(
        JSON.stringify({ error: "No authorization header" }),
        {
          status: 401,
          headers: { ...corsHeaders, "Content-Type": "application/json" },
        },
      );
    }

    const supabaseAdmin = createClient(sbUrl, sbServiceKey, {
      auth: { autoRefreshToken: false, persistSession: false },
    });

    const supabaseUser = createClient(sbUrl, sbAnonKey, {
      global: { headers: { Authorization: authHeader } },
      auth: { autoRefreshToken: false, persistSession: false },
    });

    const {
      data: { user: callerUser },
      error: callerError,
    } = await supabaseUser.auth.getUser();

    if (callerError || !callerUser) {
      return new Response(JSON.stringify({ error: "Unauthorized caller" }), {
        status: 401,
        headers: { ...corsHeaders, "Content-Type": "application/json" },
      });
    }

    const { data: adminRow } = await supabaseAdmin
      .from("admins")
      .select("id")
      .eq("id", callerUser.id)
      .maybeSingle();

    if (!adminRow) {
      return new Response(JSON.stringify({ error: "Caller is not an admin" }), {
        status: 403,
        headers: { ...corsHeaders, "Content-Type": "application/json" },
      });
    }

    const body = await req.json();
    const {
      enrollmentId,
      note,
      email,
      full_name,
      phone,
      path,
      enrollment_ref,
    } = body;

    if (!enrollmentId || !email) {
      return new Response(
        JSON.stringify({ error: "Missing enrollmentId or email" }),
        {
          status: 400,
          headers: { ...corsHeaders, "Content-Type": "application/json" },
        },
      );
    }

    let userId = null;

    const { data: existingUsers } = await supabaseAdmin.auth.admin.listUsers();
    const existingUser = existingUsers?.users?.find((u) => u.email === email);

    if (existingUser) {
      userId = existingUser.id;
      await supabaseAdmin.auth.admin.generateLink({
        type: "recovery",
        email,
        options: {
          redirectTo: `${siteUrl}/academy/set-password.html`,
        },
      });
    } else {
      const { data: inviteData, error: inviteError } =
        await supabaseAdmin.auth.admin.inviteUserByEmail(email, {
          redirectTo: `${siteUrl}/academy/set-password.html`,
          data: { full_name, phone, path, enrollment_ref, role: "student" },
        });

      if (inviteError) {
        return new Response(
          JSON.stringify({ error: "Invite failed: " + inviteError.message }),
          {
            status: 500,
            headers: { ...corsHeaders, "Content-Type": "application/json" },
          },
        );
      }

      userId = inviteData?.user?.id;
    }

    const { error: enrollError } = await supabaseAdmin
      .from("enrollments")
      .update({
        status: "approved",
        approved_by: callerUser.id,
        approved_at: new Date().toISOString(),
        admin_note: note || null,
      })
      .eq("id", enrollmentId);

    if (enrollError) {
      return new Response(
        JSON.stringify({
          error: "Enrollment update failed: " + enrollError.message,
        }),
        {
          status: 500,
          headers: { ...corsHeaders, "Content-Type": "application/json" },
        },
      );
    }

    if (userId) {
      await supabaseAdmin.from("profiles").upsert({
        id: userId,
        full_name,
        phone,
        email,
        path,
        enrollment_ref,
        status: "active",
      });
    }

    return new Response(JSON.stringify({ approved: true, userId }), {
      status: 200,
      headers: { ...corsHeaders, "Content-Type": "application/json" },
    });
  } catch (err) {
    return new Response(JSON.stringify({ error: err.message }), {
      status: 500,
      headers: { ...corsHeaders, "Content-Type": "application/json" },
    });
  }
});
