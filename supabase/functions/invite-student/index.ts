import { createClient } from "https://esm.sh/@supabase/supabase-js@2.39.3";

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

  console.log("Function started");

  try {
    const sbUrl = Deno.env.get("SUPABASE_URL");
    const sbServiceKey = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY");
    const sbAnonKey = Deno.env.get("SUPABASE_ANON_KEY");
    const siteUrl = Deno.env.get("SITE_URL") ?? "http://127.0.0.1:5500";

    console.log("Secrets loaded", {
      sbUrl: !!sbUrl,
      sbServiceKey: !!sbServiceKey,
      sbAnonKey: !!sbAnonKey,
      siteUrl,
    });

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

    console.log("Verifying caller");

    const {
      data: { user: callerUser },
      error: callerError,
    } = await supabaseUser.auth.getUser();

    if (callerError || !callerUser) {
      console.log("Caller error", callerError?.message);
      return new Response(
        JSON.stringify({
          error: "Unauthorized: " + (callerError?.message ?? "no user"),
        }),
        {
          status: 401,
          headers: { ...corsHeaders, "Content-Type": "application/json" },
        },
      );
    }

    console.log("Caller verified", callerUser.id);

    const { data: adminRow } = await supabaseAdmin
      .from("admins")
      .select("id")
      .eq("id", callerUser.id)
      .maybeSingle();

    if (!adminRow) {
      console.log("Not an admin");
      return new Response(JSON.stringify({ error: "Caller is not an admin" }), {
        status: 403,
        headers: { ...corsHeaders, "Content-Type": "application/json" },
      });
    }

    console.log("Admin verified");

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

    console.log("Body parsed", { enrollmentId, email });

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

    console.log("Sending invite to", email);

    const { data: inviteData, error: inviteError } =
      await supabaseAdmin.auth.admin.inviteUserByEmail(email, {
        redirectTo: `${siteUrl}/academy/set-password.html`,
        data: { full_name, phone, path, enrollment_ref, role: "student" },
      });

    if (inviteError) {
      console.log("Invite error", inviteError.message);
      if (
        inviteError.message.toLowerCase().includes("already") ||
        inviteError.message.toLowerCase().includes("exists") ||
        inviteError.message.toLowerCase().includes("registered")
      ) {
        console.log("User already exists, generating magic link");
        const { data: linkData, error: linkError } =
          await supabaseAdmin.auth.admin.generateLink({
            type: "magiclink",
            email,
            options: { redirectTo: `${siteUrl}/academy/set-password.html` },
          });

        if (linkError) {
          console.log("Link error", linkError.message);
          return new Response(
            JSON.stringify({ error: "Link failed: " + linkError.message }),
            {
              status: 500,
              headers: { ...corsHeaders, "Content-Type": "application/json" },
            },
          );
        }
        userId = linkData?.user?.id ?? null;
      } else {
        return new Response(
          JSON.stringify({ error: "Invite failed: " + inviteError.message }),
          {
            status: 500,
            headers: { ...corsHeaders, "Content-Type": "application/json" },
          },
        );
      }
    } else {
      userId = inviteData?.user?.id ?? null;
      console.log("Invite sent, userId", userId);
    }

    console.log("Updating enrollment");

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
      console.log("Enrollment error", enrollError.message);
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

    console.log("Upserting profile");

    if (userId) {
      const { error: profileError } = await supabaseAdmin
        .from("profiles")
        .upsert({
          id: userId,
          full_name,
          phone,
          email,
          path,
          enrollment_ref,
          status: "active",
        });
      if (profileError) {
        console.log("Profile error", profileError.message);
      }
    }

    console.log("Done — returning success");

    return new Response(JSON.stringify({ approved: true, userId }), {
      status: 200,
      headers: { ...corsHeaders, "Content-Type": "application/json" },
    });
  } catch (err) {
    console.error("Caught error", err.message, err.stack);
    return new Response(JSON.stringify({ error: err.message }), {
      status: 500,
      headers: { ...corsHeaders, "Content-Type": "application/json" },
    });
  }
});
