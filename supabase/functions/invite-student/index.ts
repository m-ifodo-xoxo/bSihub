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

  try {
    const sbUrl = Deno.env.get("SUPABASE_URL");
    const sbServiceKey = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY");
    const siteUrl = Deno.env.get("SITE_URL") ?? "http://127.0.0.1:5500";
    const brevoKey = Deno.env.get("BREVO_KEY");

    const authHeader = req.headers.get("Authorization");
    if (!authHeader || !authHeader.startsWith("Bearer ")) {
      return new Response(
        JSON.stringify({ error: "No authorization header" }),
        {
          status: 401,
          headers: { ...corsHeaders, "Content-Type": "application/json" },
        },
      );
    }

    const token = authHeader.replace("Bearer ", "");

    const supabaseAdmin = createClient(sbUrl, sbServiceKey, {
      auth: { autoRefreshToken: false, persistSession: false },
    });

    const {
      data: { user },
      error: userError,
    } = await supabaseAdmin.auth.getUser(token);

    if (userError || !user) {
      return new Response(
        JSON.stringify({
          error: "Invalid token: " + (userError?.message ?? "no user"),
        }),
        {
          status: 401,
          headers: { ...corsHeaders, "Content-Type": "application/json" },
        },
      );
    }

    const { data: adminRow } = await supabaseAdmin
      .from("admins")
      .select("id")
      .eq("id", user.id)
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

    const { data: linkData, error: linkError } =
      await supabaseAdmin.auth.admin.generateLink({
        type: "invite",
        email,
        options: {
          redirectTo: `${siteUrl}/academy/set-password.html`,
          data: { full_name, phone, path, enrollment_ref, role: "student" },
        },
      });

    if (linkError) {
      return new Response(
        JSON.stringify({
          error: "Link generation failed: " + linkError.message,
        }),
        {
          status: 500,
          headers: { ...corsHeaders, "Content-Type": "application/json" },
        },
      );
    }

    const inviteLink = linkData?.properties?.action_link;
    const userId = linkData?.user?.id ?? null;

    if (!inviteLink) {
      return new Response(
        JSON.stringify({ error: "No invite link returned" }),
        {
          status: 500,
          headers: { ...corsHeaders, "Content-Type": "application/json" },
        },
      );
    }

    const emailRes = await fetch("https://api.brevo.com/v3/smtp/email", {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "api-key": brevoKey,
      },
      body: JSON.stringify({
        sender: {
          name: "bSiFinance Academy",
          email: "tevasdaindustries@gmail.com",
        },
        to: [{ email, name: full_name }],
        subject: "You have been accepted — bSiFinance Academy",
        htmlContent: `
          <div style="font-family:Inter,Arial,sans-serif;max-width:600px;margin:0 auto;background:#f4f1eb;padding:24px;border-radius:12px">
            <div style="background:#fff;border-radius:10px;padding:36px;border:1px solid rgba(0,0,0,0.08)">
              <div style="font-size:24px;font-weight:900;color:#14120d;margin-bottom:8px">
                You are in. 🎓
              </div>
              <div style="font-size:15px;color:#5c574c;margin-bottom:24px;line-height:1.6">
                Hi ${full_name}, your enrollment has been approved. Click the button below to create your password and access your course dashboard.
              </div>
              <a href="${inviteLink}" style="display:inline-block;background:#c8952e;color:#fff;text-decoration:none;padding:14px 28px;border-radius:9px;font-size:15px;font-weight:800;margin-bottom:24px">
                Create Password & Enter Dashboard →
              </a>
              <div style="font-size:13px;color:#5c574c;line-height:1.6;margin-top:16px;padding-top:16px;border-top:1px solid rgba(0,0,0,0.08)">
                This link expires in 24 hours. If you did not expect this email please ignore it.
              </div>
              <div style="font-size:12px;color:#b0aa9f;margin-top:8px">
                bSiFinance Academy · bSiHub
              </div>
            </div>
          </div>
        `,
      }),
    });

    if (!emailRes.ok) {
      const emailErr = await emailRes.text();
      return new Response(
        JSON.stringify({ error: "Email send failed: " + emailErr }),
        {
          status: 500,
          headers: { ...corsHeaders, "Content-Type": "application/json" },
        },
      );
    }

    const { error: enrollError } = await supabaseAdmin
      .from("enrollments")
      .update({
        status: "approved",
        approved_by: user.id,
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
