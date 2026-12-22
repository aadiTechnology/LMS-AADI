import { useEffect, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { useLocation, useParams } from "wouter";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { useAuth } from "@/hooks/use-auth";
import { apiRequest, queryClient } from "@/lib/queryClient";
import { CheckCircle2, Clock, Loader2, Lock, MessageCircle, ShieldCheck, XCircle } from "lucide-react";

import logo from "@/assets/aadi-logo.png";

const BRAND = "Aadi Technology";

// Policy links in the footer point to sections of the landing page.
// Fill in the landing page address (e.g. "https://www.aaditechnology.com") to show them.
// Each section on the landing page needs a matching id (id="terms", id="privacy", id="refund").
const LANDING_URL: string = "https://aadicareerbridge.aaditechnology.com";
const POLICY_LINKS = [
  { label: "Terms & Conditions", anchor: "terms" },
  { label: "Privacy Policy", anchor: "privacy" },
  { label: "Refund & Cancellation Policy", anchor: "refund" },
];

type PublicPackage = {
  slug: string;
  name: string;
  description: string | null;
  tier: string | null;
  price: number;
  originalPrice: number | null;
  currency: string;
  accessDays: number | null;
  videoHours: number | null;
  courseDurationDays: number | null;
  features: string[];
  courses: string[];
  onSale: boolean;
};

type CreatedOrder = {
  orderId: number;
  razorpayOrderId: string;
  keyId: string;
  amount: number;
  currency: string;
  packageName: string;
  prefill: { name: string; email: string; contact: string };
};

type OrderDetails = {
  id: number;
  status: "created" | "paid" | "failed" | "refunded";
  packageName: string;
  amount: number;
  paymentId: string | null;
  paidAt: string | null;
  accessExpiresAt: string | null;
  courses: { id: number; title: string }[];
  whatsappLink: string | null;
};

declare global {
  interface Window {
    Razorpay?: new (options: Record<string, unknown>) => { open(): void; on(event: string, cb: (resp: any) => void): void };
  }
}

const inr = (n: number) => "₹" + n.toLocaleString("en-IN");
const accessLabel = (days: number | null) => (days ? `${days} days access` : "Lifetime access");

function loadRazorpayScript(): Promise<void> {
  if (window.Razorpay) return Promise.resolve();
  return new Promise((resolve, reject) => {
    const s = document.createElement("script");
    s.src = "https://checkout.razorpay.com/v1/checkout.js";
    s.onload = () => resolve();
    s.onerror = () => reject(new Error("Couldn't load the payment window. Check your internet connection."));
    document.body.appendChild(s);
  });
}

function Shell({ children }: { children: React.ReactNode }) {
  return (
    <div className="min-h-screen bg-gradient-to-br from-[#EEF3F5] via-white to-[#E4EBEE]">
      <header className="border-b bg-white">
        <div className="mx-auto flex max-w-5xl items-center justify-between px-4 py-3">
          <img src={logo} alt={BRAND} className="h-16 w-auto sm:h-[88px]" />
          <span className="flex items-center gap-1 text-xs text-muted-foreground">
            <ShieldCheck className="h-4 w-4" /> Secure checkout
          </span>
        </div>
      </header>
      <main className="mx-auto max-w-5xl px-4 py-8">{children}</main>
      {LANDING_URL && (
        <footer className="mx-auto max-w-5xl px-4 pb-8 text-center text-xs text-muted-foreground">
          <nav className="flex flex-wrap justify-center gap-x-4 gap-y-1">
            {POLICY_LINKS.map((p) => (
              <a
                key={p.anchor}
                href={`${LANDING_URL.replace(/\/+$/, "")}/#${p.anchor}`}
                target="_blank"
                rel="noopener noreferrer"
                className="underline-offset-2 hover:underline"
              >
                {p.label}
              </a>
            ))}
          </nav>
        </footer>
      )}
    </div>
  );
}

function PackageSummary({ pkg }: { pkg: PublicPackage }) {
  const off = pkg.originalPrice ? Math.round((1 - pkg.price / pkg.originalPrice) * 100) : 0;
  return (
    <Card>
      <CardHeader>
        <p className="text-xs font-semibold uppercase tracking-wide text-primary">Your package</p>
        <CardTitle className="text-2xl">{pkg.name}</CardTitle>
      </CardHeader>
      <CardContent className="space-y-5">
        <div className="flex flex-wrap items-baseline gap-3">
          <span className="text-3xl font-bold">{inr(pkg.price)}</span>
          {pkg.originalPrice && (
            <>
              <s className="text-muted-foreground">{inr(pkg.originalPrice)}</s>
              <span className="rounded-full bg-emerald-100 px-2 py-0.5 text-xs font-semibold text-emerald-700">{off}% off</span>
            </>
          )}
        </div>
        <p className="flex items-center gap-2 text-sm text-muted-foreground">
          <Clock className="h-4 w-4" /> {accessLabel(pkg.accessDays)} from the day you pay
        </p>
        {(pkg.videoHours || pkg.courseDurationDays) && (
          <p className="text-sm text-muted-foreground">
            {[pkg.videoHours && `${pkg.videoHours} hours of live videos`, pkg.courseDurationDays && `${pkg.courseDurationDays}-day course`].filter(Boolean).join(" · ")}
          </p>
        )}
        <div>
          <p className="mb-2 text-sm font-semibold">Courses included</p>
          <ul className="space-y-1 text-sm">
            {pkg.courses.map((c) => (
              <li key={c} className="flex gap-2">
                <CheckCircle2 className="mt-0.5 h-4 w-4 shrink-0 text-primary" /> {c}
              </li>
            ))}
          </ul>
        </div>
        {pkg.features.length > 0 && (
          <div className="flex flex-wrap gap-2">
            {pkg.features.map((f) => (
              <span key={f} className="rounded-full bg-muted px-3 py-1 text-xs">
                {f}
              </span>
            ))}
          </div>
        )}
      </CardContent>
    </Card>
  );
}

// Sign-up steps: type email -> "sent" (check inbox) -> link opened: "checking" -> "details" (name, phone, password).
type SignupStep = "email" | "sent" | "checking" | "details" | "invalid";

function AuthBox({ slug }: { slug: string }) {
  const [tab, setTab] = useState("signup");
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [step, setStep] = useState<SignupStep>("email");
  const [email, setEmail] = useState("");
  const [token, setToken] = useState("");
  const [form, setForm] = useState({
    firstName: "", lastName: "", mobileNumber: "",
    gender: "", dateOfBirth: "", educationLevel: "", schoolCollege: "", yearOfStudy: "",
    password: "", confirm: "",
  });
  const [login, setLogin] = useState({ username: "", password: "" });

  // Opened from the emailed link (?verify=...): check it, then remove it from the address bar so it
  // isn't left in browser history or sent to other sites in the Referer header.
  useEffect(() => {
    const t = new URLSearchParams(window.location.search).get("verify");
    if (!t) return;
    window.history.replaceState(null, "", window.location.pathname);
    setStep("checking");
    apiRequest("GET", `/api/checkout/email-link/${encodeURIComponent(t)}`)
      .then((r) => r.json())
      .then((d: { email: string }) => {
        setToken(t);
        setEmail(d.email);
        setStep("details");
      })
      .catch((err) => {
        setError(err instanceof Error ? err.message : "This link isn't valid.");
        setStep("invalid");
      });
  }, []);

  const sendLink = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    setBusy(true);
    try {
      await apiRequest("POST", "/api/checkout/email-link", { email, slug });
      setStep("sent");
    } catch (err) {
      setError(err instanceof Error ? err.message : "Something went wrong");
    } finally {
      setBusy(false);
    }
  };

  const goToLogin = () => {
    setLogin({ username: email.trim(), password: "" });
    setError(null);
    setTab("login");
  };

  const done = async (res: Response) => {
    queryClient.setQueryData(["/api/user"], await res.json());
  };

  const submit = async (e: React.FormEvent, kind: "signup" | "login") => {
    e.preventDefault();
    setError(null);
    setBusy(true);
    try {
      if (kind === "signup") {
        if (form.password !== form.confirm) throw new Error("The two passwords don't match.");
        const { confirm: _confirm, ...details } = form;
        await done(await apiRequest("POST", "/api/checkout/register", { ...details, token }));
      } else {
        // Usernames are case-sensitive on the server. Try exactly what was typed first
        // (e.g. "GayatriK26"), then the lower-case form (accounts made at checkout use a lower-case email).
        const typed = login.username.trim();
        try {
          await done(await apiRequest("POST", "/api/login", { username: typed, password: login.password }));
        } catch (first) {
          if (typed === typed.toLowerCase()) throw first;
          await done(await apiRequest("POST", "/api/login", { username: typed.toLowerCase(), password: login.password }));
        }
      }
    } catch (err) {
      const msg = err instanceof Error ? err.message : "Something went wrong";
      setError(kind === "login" && /unauthorized/i.test(msg) ? "Wrong email or password." : msg);
    } finally {
      setBusy(false);
    }
  };

  const field = (key: keyof typeof form, label: string, type = "text", auto?: string) => (
    <div className="space-y-1">
      <Label htmlFor={key}>{label}</Label>
      <Input
        id={key}
        type={type}
        autoComplete={auto}
        required
        {...(type === "date" ? { min: "1900-01-01", max: new Date().toISOString().slice(0, 10) } : {})}
        value={form[key]}
        onChange={(e) => setForm({ ...form, [key]: e.target.value })}
      />
    </div>
  );

  // Same choices as the main registration form.
  const choice = (key: keyof typeof form, label: string, options: string[], placeholder: string) => (
    <div className="space-y-1">
      <Label htmlFor={key}>{label}</Label>
      <select
        id={key}
        required
        value={form[key]}
        onChange={(e) => setForm({ ...form, [key]: e.target.value })}
        className="flex h-10 w-full rounded-md border border-input bg-background px-3 py-2 text-sm ring-offset-background focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
      >
        <option value="" disabled>{placeholder}</option>
        {options.map((o) => <option key={o} value={o}>{o}</option>)}
      </select>
    </div>
  );

  return (
    <Card>
      <CardHeader>
        <CardTitle className="text-lg">Sign in to continue</CardTitle>
        <p className="text-sm text-muted-foreground">Your course will be added to this account after payment.</p>
      </CardHeader>
      <CardContent>
        <Tabs value={tab} onValueChange={(v) => { setTab(v); setError(null); }}>
          <TabsList className="mb-4 grid w-full grid-cols-2">
            <TabsTrigger value="signup">New here? Sign up</TabsTrigger>
            <TabsTrigger value="login">I have an account</TabsTrigger>
          </TabsList>
          <TabsContent value="signup">
            {step === "checking" && <Loader2 className="mx-auto my-8 h-6 w-6 animate-spin text-primary" />}

            {(step === "email" || step === "invalid") && (
              <form className="space-y-3" onSubmit={sendLink}>
                {step === "invalid" && error && <p className="text-sm text-destructive">{error}</p>}
                <div className="space-y-1">
                  <Label htmlFor="signup-email">Your email</Label>
                  <Input id="signup-email" type="email" autoComplete="email" required value={email} onChange={(e) => setEmail(e.target.value)} />
                  <p className="text-xs text-muted-foreground">We'll email you a link to verify it. No password needed yet.</p>
                </div>
                {step === "email" && error && (
                  <p className="text-sm text-destructive">
                    {error}{" "}
                    {/log in instead/i.test(error) && (
                      <button type="button" className="font-medium underline" onClick={goToLogin}>
                        Log in
                      </button>
                    )}
                  </p>
                )}
                <Button type="submit" className="w-full" disabled={busy}>
                  {busy && <Loader2 className="mr-2 h-4 w-4 animate-spin" />} Send verification link
                </Button>
              </form>
            )}

            {step === "sent" && (
              <div className="space-y-3 text-sm">
                <p className="font-medium">Check your email</p>
                <p className="text-muted-foreground">
                  We sent a link to <b className="text-foreground">{email}</b>. Open it to continue. It works once and expires in 30 minutes.
                  Not there? Look in your spam folder.
                </p>
                <Button type="button" variant="outline" className="w-full" onClick={() => { setError(null); setStep("email"); }}>
                  Use a different email or resend
                </Button>
              </div>
            )}

            {step === "details" && (
              <form className="space-y-3" onSubmit={(e) => submit(e, "signup")}>
                <p className="rounded-md bg-teal-50 px-3 py-2 text-sm text-teal-800">
                  Email verified: <b>{email}</b>
                </p>
                <div className="grid grid-cols-2 gap-3">
                  {field("firstName", "First name", "text", "given-name")}
                  {field("lastName", "Last name", "text", "family-name")}
                </div>
                {field("mobileNumber", "WhatsApp number", "tel", "tel")}
                <div className="grid grid-cols-2 gap-3">
                  {choice("gender", "Gender", ["Male", "Female", "Other", "Prefer not to say"], "Select")}
                  {field("dateOfBirth", "Date of birth", "date", "bday")}
                </div>
                <p className="border-b pb-1 pt-2 text-sm font-semibold text-primary">Academic details</p>
                {choice("educationLevel", "Education level", ["10th", "12th", "Diploma", "Graduate", "Postgraduate"], "Select your education level")}
                {field("schoolCollege", "School / College name")}
                {choice("yearOfStudy", "Year of study", ["1st Year", "2nd Year", "3rd Year", "4th Year", "Final Year", "Completed"], "Select your year of study")}
                {field("password", "Create password (min 8 characters)", "password", "new-password")}
                {field("confirm", "Confirm password", "password", "new-password")}
                {error && <p className="text-sm text-destructive">{error}</p>}
                <Button type="submit" className="w-full" disabled={busy}>
                  {busy && <Loader2 className="mr-2 h-4 w-4 animate-spin" />} Create account & continue
                </Button>
              </form>
            )}
          </TabsContent>
          <TabsContent value="login">
            <form className="space-y-3" onSubmit={(e) => submit(e, "login")}>
              <div className="space-y-1">
                <Label htmlFor="username">Email or username</Label>
                <Input id="username" autoComplete="username" required value={login.username} onChange={(e) => setLogin({ ...login, username: e.target.value })} />
              </div>
              <div className="space-y-1">
                <Label htmlFor="login-password">Password</Label>
                <Input id="login-password" type="password" autoComplete="current-password" required value={login.password} onChange={(e) => setLogin({ ...login, password: e.target.value })} />
              </div>
              {error && <p className="text-sm text-destructive">{error}</p>}
              <Button type="submit" className="w-full" disabled={busy}>
                {busy && <Loader2 className="mr-2 h-4 w-4 animate-spin" />} Log in & continue
              </Button>
            </form>
          </TabsContent>
        </Tabs>
      </CardContent>
    </Card>
  );
}

function PayBox({ pkg }: { pkg: PublicPackage }) {
  const { user, logoutMutation } = useAuth();
  const [, navigate] = useLocation();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  if (!user) return null;

  if (user.role !== "student") {
    return (
      <Card>
        <CardContent className="space-y-3 pt-6">
          <p className="text-sm">
            You're logged in as an <b>{user.role}</b>. Packages can only be bought with a student account.
          </p>
          <Button variant="outline" onClick={() => logoutMutation.mutate()}>Log out</Button>
        </CardContent>
      </Card>
    );
  }

  const pay = async () => {
    setError(null);
    setBusy(true);
    try {
      await loadRazorpayScript();
      const order: CreatedOrder = await (await apiRequest("POST", "/api/checkout/orders", { slug: pkg.slug, userId: user.id })).json();
      const rzp = new window.Razorpay!({
        key: order.keyId,
        amount: order.amount,
        currency: order.currency,
        order_id: order.razorpayOrderId,
        name: BRAND,
        description: order.packageName,
        prefill: order.prefill,
        theme: { color: "#0f766e" },
        handler: async (resp: Record<string, string>) => {
          setBusy(true);
          try {
            await apiRequest("POST", "/api/checkout/orders/verify", resp);
            navigate(`/checkout/success/${order.orderId}`);
          } catch (err) {
            setError(err instanceof Error ? err.message : "We couldn't confirm your payment. Please contact us.");
            setBusy(false);
          }
        },
        modal: { ondismiss: () => setBusy(false) },
      });
      rzp.on("payment.failed", (resp) => {
        const reason: string = resp?.error?.description || "Payment failed";
        setError(`${reason}. You can try again.`);
        apiRequest("POST", "/api/checkout/orders/failed", {
          razorpay_order_id: order.razorpayOrderId,
          razorpay_payment_id: resp?.error?.metadata?.payment_id,
          reason,
        }).catch(() => {});
      });
      rzp.open();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Something went wrong");
      setBusy(false);
    }
  };

  return (
    <Card>
      <CardHeader>
        <CardTitle className="text-lg">Complete your payment</CardTitle>
      </CardHeader>
      <CardContent className="space-y-4">
        <div className="rounded-lg bg-muted/60 p-3 text-sm">
          Signed in as <b>{user.firstName} {user.lastName}</b>
          <br />
          <span className="text-muted-foreground">{user.email}</span>
          <button className="ml-2 text-xs text-primary underline" onClick={() => logoutMutation.mutate()}>
            Not you?
          </button>
        </div>
        <div className="flex justify-between text-sm">
          <span>Total payable</span>
          <b className="text-lg">{inr(pkg.price)}</b>
        </div>
        {error && <p className="text-sm text-destructive">{error}</p>}
        <Button className="h-11 w-full" onClick={pay} disabled={busy || !pkg.onSale}>
          {busy ? <Loader2 className="mr-2 h-4 w-4 animate-spin" /> : <Lock className="mr-2 h-4 w-4" />}
          {pkg.onSale ? `Pay ${inr(pkg.price)}` : "Not available right now"}
        </Button>
        <p className="text-center text-xs text-muted-foreground">UPI · Cards · Net banking · Wallets — secured by Razorpay</p>
      </CardContent>
    </Card>
  );
}

export function CheckoutPage() {
  const { slug } = useParams<{ slug: string }>();
  const { user, isLoading } = useAuth();
  const { data: pkg, isLoading: loadingPkg, error } = useQuery<PublicPackage>({ queryKey: [`/api/checkout/packages/${slug}`] });

  useEffect(() => {
    document.title = pkg ? `Checkout · ${pkg.name}` : "Checkout";
  }, [pkg]);

  if (loadingPkg || isLoading) {
    return (
      <Shell>
        <Loader2 className="mx-auto h-8 w-8 animate-spin text-primary" />
      </Shell>
    );
  }
  if (error || !pkg) {
    return (
      <Shell>
        <Card className="mx-auto max-w-md">
          <CardContent className="pt-6 text-center">{error instanceof Error ? error.message : "Package not found."}</CardContent>
        </Card>
      </Shell>
    );
  }

  return (
    <Shell>
      <div className="grid gap-6 md:grid-cols-[1.2fr_1fr]">
        <PackageSummary pkg={pkg} />
        <div>{user ? <PayBox pkg={pkg} /> : <AuthBox slug={pkg.slug} />}</div>
      </div>
    </Shell>
  );
}

export function CheckoutSuccessPage() {
  const { id } = useParams<{ id: string }>();
  const [, navigate] = useLocation();
  const { user, isLoading } = useAuth();
  const { data: order, isLoading: loadingOrder, error } = useQuery<OrderDetails>({
    queryKey: [`/api/checkout/orders/${id}`],
    enabled: !!user,
  });

  if (isLoading || (user && loadingOrder)) {
    return (
      <Shell>
        <Loader2 className="mx-auto h-8 w-8 animate-spin text-primary" />
      </Shell>
    );
  }
  if (!user || error || !order) {
    return (
      <Shell>
        <Card className="mx-auto max-w-md">
          <CardContent className="pt-6 text-center">Please log in to see this order.</CardContent>
        </Card>
      </Shell>
    );
  }

  const paid = order.status === "paid";
  return (
    <Shell>
      <Card className="mx-auto max-w-xl text-center">
        <CardContent className="space-y-5 pt-8">
          {paid ? <CheckCircle2 className="mx-auto h-14 w-14 text-emerald-600" /> : <XCircle className="mx-auto h-14 w-14 text-destructive" />}
          <div>
            <h1 className="text-2xl font-bold">{paid ? "Payment successful 🎉" : "Payment not completed"}</h1>
            <p className="mt-1 text-muted-foreground">
              {paid ? `You're enrolled in ${order.packageName}.` : "No course was unlocked. You can try again from the package page."}
            </p>
          </div>
          {paid && (
            <>
              <div className="rounded-lg bg-muted/60 p-4 text-left text-sm">
                <p><b>Amount paid:</b> {inr(order.amount)}</p>
                <p><b>Payment ID:</b> {order.paymentId}</p>
                <p><b>Access:</b> {order.accessExpiresAt ? `until ${new Date(order.accessExpiresAt).toLocaleDateString("en-IN", { day: "numeric", month: "short", year: "numeric" })}` : "Lifetime"}</p>
                <p className="mt-2"><b>Courses unlocked:</b></p>
                <ul className="list-inside list-disc">
                  {order.courses.map((c) => <li key={c.id}>{c.title}</li>)}
                </ul>
              </div>
              <div className="flex flex-col gap-3 sm:flex-row sm:justify-center">
                <Button onClick={() => navigate("/student/my-courses")}>Go to my courses</Button>
                {order.whatsappLink ? (
                  <Button asChild variant="outline" className="border-emerald-600 text-emerald-700">
                    <a href={order.whatsappLink} target="_blank" rel="noopener noreferrer">
                      <MessageCircle className="mr-2 h-4 w-4" /> Join our WhatsApp group
                    </a>
                  </Button>
                ) : (
                  <p className="text-sm text-muted-foreground">Our team will add you to the WhatsApp group shortly.</p>
                )}
              </div>
            </>
          )}
        </CardContent>
      </Card>
    </Shell>
  );
}
