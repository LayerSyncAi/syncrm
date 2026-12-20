/**
 * The welcome tour: five short screens shown once, before the first sign-in,
 * that say what SyncEstate does. Swipe or tap Next; Skip goes straight to
 * sign-in. Charcoal with the green mark, like the splash and sign-in, so the
 * three read as one opening.
 */
import { useRef, useState, type ReactNode } from "react";
import { Image, Pressable, ScrollView, Text, View, useWindowDimensions, type NativeScrollEvent, type NativeSyntheticEvent, type ScrollViewInstance } from "react-native";
import { useRouter } from "expo-router";
import { SafeAreaView } from "react-native-safe-area-context";
import { StatusBar } from "expo-status-bar";
import { ProductIcon, type ProductIconKey } from "../components/ProductIcon";
import { MODULES, MODULE_ORDER } from "../lib/modules";
import { markWelcomeSeen } from "../lib/onboarding";
import { colors, font, radius, space } from "../lib/theme";

const INK = colors.ink;
const TEXT = "#ffffff";
const SOFT = "rgba(238,242,243,0.72)";
const FAINT = "rgba(238,242,243,0.45)";
const PANEL = "rgba(255,255,255,0.06)";
const LINE = "rgba(255,255,255,0.10)";
const GREEN = colors.primary;
const AMBER = "#f2b544";

type Slide = { key: string; title: string; body: string; hero: ReactNode };

export default function Welcome() {
  const router = useRouter();
  const { width, height } = useWindowDimensions();
  const pager = useRef<ScrollViewInstance>(null);
  const [page, setPage] = useState(0);
  // Each page fills the pager exactly, so the words sit in the same place on every page.
  const [pagerHeight, setPagerHeight] = useState(0);
  // Smaller phones (iPhone SE) get a tighter hero.
  const compact = height < 720;

  const slides: Slide[] = [
    {
      key: "suite",
      title: "Your whole agency in one app",
      body: "Leads, rentals, money, valuations and developments, all with one sign-in.",
      hero: <SuiteHero />,
    },
    {
      key: "crm",
      title: "Every lead, every deal",
      body: "Follow buyers and tenants from the first call to a signed deal, with viewings and follow-ups on your calendar.",
      hero: <CrmHero />,
    },
    {
      key: "stay",
      title: "Rentals without the chasing",
      body: "Leases, rent invoices, receipts and arrears in one place, with repairs and inspections from your phone.",
      hero: <StayHero />,
    },
    {
      key: "money",
      title: "Money and valuations, kept straight",
      body: "Trust accounts, invoices and landlord payouts, and valuations from instruction to signed report.",
      hero: <MoneyHero />,
    },
    {
      key: "dev",
      title: "Developments and marketing",
      body: "See which stands are free, hold them for buyers, and turn listings into posts and flyers.",
      hero: <DevHero />,
    },
  ];
  const last = page === slides.length - 1;

  const finish = () => {
    markWelcomeSeen();
    router.replace("/sign-in");
  };
  const next = () => {
    if (last) return finish();
    pager.current?.scrollTo({ x: width * (page + 1), animated: true });
    setPage(page + 1);
  };
  const onScrollEnd = (e: NativeSyntheticEvent<NativeScrollEvent>) => {
    setPage(Math.round(e.nativeEvent.contentOffset.x / width));
  };

  return (
    <SafeAreaView style={{ flex: 1, backgroundColor: INK }}>
      <StatusBar style="light" />
      {/* Brand on the left, Skip on the right. */}
      <View style={{ flexDirection: "row", alignItems: "center", justifyContent: "space-between", paddingHorizontal: space.xl, height: 52 }}>
        <View style={{ flexDirection: "row", alignItems: "center", gap: space.sm }}>
          <Image source={require("../assets/images/logo-mark.png")} style={{ width: 20, height: 23 }} resizeMode="contain" />
          <Text style={{ color: TEXT, fontSize: font.md, fontWeight: "700", letterSpacing: -0.2 }}>SyncEstate</Text>
        </View>
        {!last && (
          <Pressable onPress={finish} hitSlop={12} accessibilityRole="button" accessibilityLabel="Skip the tour">
            <Text style={{ color: SOFT, fontSize: font.md, fontWeight: "600" }}>Skip</Text>
          </Pressable>
        )}
      </View>

      <ScrollView
        ref={pager}
        horizontal
        pagingEnabled
        bounces={false}
        showsHorizontalScrollIndicator={false}
        onMomentumScrollEnd={onScrollEnd}
        onLayout={(e) => setPagerHeight(e.nativeEvent.layout.height)}
        style={{ flex: 1 }}
      >
        {slides.map((s, i) => (
          <View
            key={s.key}
            style={{ width, height: pagerHeight || undefined, paddingHorizontal: space.xl }}
            accessible
            accessibilityLabel={`${s.title}. ${s.body}. Page ${i + 1} of ${slides.length}`}
          >
            <View style={{ flex: 1, alignItems: "center", justifyContent: "center", paddingVertical: compact ? space.sm : space.xl }}>
              {/* Short screens (iPhone SE) draw the picture a little smaller so it never meets the title. */}
              <View style={{ width: "100%", alignItems: "center", transform: [{ scale: compact ? 0.8 : 1 }] }}>{s.hero}</View>
            </View>
            <View style={{ gap: space.md, paddingBottom: space.sm, minHeight: compact ? 150 : 168 }}>
              <Text style={{ color: TEXT, fontSize: compact ? 26 : 30, fontWeight: "700", letterSpacing: -0.8, lineHeight: compact ? 31 : 36 }}>{s.title}</Text>
              <Text style={{ color: SOFT, fontSize: font.lg, lineHeight: 24 }}>{s.body}</Text>
            </View>
          </View>
        ))}
      </ScrollView>

      <View style={{ paddingHorizontal: space.xl, paddingTop: space.md, paddingBottom: space.lg, gap: space.lg }}>
        <View style={{ flexDirection: "row", gap: 6 }} accessibilityElementsHidden importantForAccessibility="no-hide-descendants">
          {slides.map((s, i) => (
            <View key={s.key} style={{ height: 6, width: i === page ? 22 : 6, borderRadius: 3, backgroundColor: i === page ? GREEN : "rgba(255,255,255,0.22)" }} />
          ))}
        </View>
        <Pressable
          onPress={next}
          accessibilityRole="button"
          style={({ pressed }) => ({
            height: 54,
            borderRadius: radius.pill,
            backgroundColor: GREEN,
            alignItems: "center",
            justifyContent: "center",
            opacity: pressed ? 0.85 : 1,
          })}
        >
          <Text style={{ color: colors.onPrimary, fontSize: font.lg, fontWeight: "700" }}>{last ? "Get started" : "Next"}</Text>
        </Pressable>
        <Text style={{ color: FAINT, fontSize: font.sm, textAlign: "center", minHeight: 18 }}>
          {last ? "Your agency sets up your sign-in." : " "}
        </Text>
      </View>
    </SafeAreaView>
  );
}

// ── Illustrations ──────────────────────────────────────────────────────
// Drawn with plain views, in the app's own components' shapes, so they stay
// sharp at any size and match what people see after signing in.

function Panel({ children, style }: { children: ReactNode; style?: object }) {
  return <View style={[{ backgroundColor: PANEL, borderColor: LINE, borderWidth: 1, borderRadius: radius.lg, padding: space.lg }, style]}>{children}</View>;
}

function IconTile({ product, size = 44 }: { product: ProductIconKey; size?: number }) {
  return (
    <View style={{ width: size, height: size, borderRadius: size * 0.32, backgroundColor: "rgba(155,216,61,0.12)", alignItems: "center", justifyContent: "center" }}>
      <ProductIcon name={product} size={size * 0.5} color={GREEN} />
    </View>
  );
}

function Pill({ label, tone }: { label: string; tone: "good" | "warn" | "plain" }) {
  const c = tone === "good" ? GREEN : tone === "warn" ? AMBER : SOFT;
  return (
    <View style={{ borderRadius: radius.pill, paddingHorizontal: 9, paddingVertical: 3, backgroundColor: tone === "plain" ? "rgba(255,255,255,0.08)" : `${c}22` }}>
      <Text style={{ color: c, fontSize: font.xs, fontWeight: "700" }}>{label}</Text>
    </View>
  );
}

function Line({ left, right, sub }: { left: string; right: ReactNode; sub?: string }) {
  return (
    <View style={{ flexDirection: "row", alignItems: "center", justifyContent: "space-between", gap: space.md, paddingVertical: 10 }}>
      <View style={{ flex: 1 }}>
        <Text style={{ color: TEXT, fontSize: font.md, fontWeight: "600" }} numberOfLines={1}>{left}</Text>
        {!!sub && <Text style={{ color: FAINT, fontSize: font.xs, marginTop: 2 }} numberOfLines={1}>{sub}</Text>}
      </View>
      {right}
    </View>
  );
}

function Header({ product, title }: { product: ProductIconKey; title: string }) {
  return (
    <View style={{ flexDirection: "row", alignItems: "center", gap: space.md, marginBottom: space.sm }}>
      <IconTile product={product} size={36} />
      <Text style={{ color: TEXT, fontSize: font.lg, fontWeight: "700" }}>{title}</Text>
    </View>
  );
}

const HERO_WIDTH = 320;

function SuiteHero() {
  return (
    <View style={{ width: "100%", maxWidth: HERO_WIDTH, gap: space.xl, alignItems: "center" }}>
      <Image source={require("../assets/images/logo-mark.png")} style={{ width: 64, height: 74 }} resizeMode="contain" />
      <View style={{ flexDirection: "row", flexWrap: "wrap", gap: space.sm, justifyContent: "center" }}>
        {MODULE_ORDER.map((k) => (
          <View key={k} style={{ width: "31%", alignItems: "center", gap: 6, paddingVertical: space.md, backgroundColor: PANEL, borderColor: LINE, borderWidth: 1, borderRadius: radius.md }}>
            <ProductIcon name={MODULES[k].product} size={22} color={GREEN} />
            <Text style={{ color: TEXT, fontSize: font.xs, fontWeight: "600" }}>{MODULES[k].name}</Text>
          </View>
        ))}
      </View>
    </View>
  );
}

function CrmHero() {
  const stages: Array<[string, number]> = [
    ["New", 0.9],
    ["Contacted", 0.68],
    ["Viewing", 0.5],
    ["Offer made", 0.3],
    ["Won", 0.18],
  ];
  return (
    <View style={{ width: "100%", maxWidth: HERO_WIDTH, gap: space.md }}>
      <Panel>
        <Header product="crm" title="Pipeline" />
        <View style={{ gap: 10 }}>
          {stages.map(([name, share], i) => (
            <View key={name} style={{ gap: 4 }}>
              <Text style={{ color: SOFT, fontSize: font.xs }}>{name}</Text>
              <View style={{ height: 8, borderRadius: 4, backgroundColor: "rgba(255,255,255,0.08)" }}>
                <View style={{ height: 8, borderRadius: 4, width: `${share * 100}%`, backgroundColor: GREEN, opacity: 1 - i * 0.14 }} />
              </View>
            </View>
          ))}
        </View>
      </Panel>
      <Panel style={{ paddingVertical: space.sm }}>
        <Line left="Viewing with a buyer" sub="Tomorrow, 10:00 · 4 bed house" right={<Pill label="Booked" tone="good" />} />
      </Panel>
    </View>
  );
}

function StayHero() {
  return (
    <Panel style={{ width: "100%", maxWidth: HERO_WIDTH }}>
      <Header product="stay" title="Avondale Court" />
      <Line left="Flat 1" sub="Rent USD 650 · due on the 1st" right={<Pill label="Paid" tone="good" />} />
      <View style={{ height: 1, backgroundColor: LINE }} />
      <Line left="Flat 2" sub="USD 600 overdue · 19 days" right={<Pill label="Arrears" tone="warn" />} />
      <View style={{ height: 1, backgroundColor: LINE }} />
      <Line left="Kitchen tap leaking" sub="Repair · Flat 2" right={<Pill label="In progress" tone="plain" />} />
    </Panel>
  );
}

function MoneyHero() {
  return (
    <View style={{ width: "100%", maxWidth: HERO_WIDTH, gap: space.md }}>
      <Panel>
        <Header product="finance" title="Trust account" />
        <Text style={{ color: FAINT, fontSize: font.xs, textTransform: "uppercase", letterSpacing: 0.8 }}>Held for landlords and tenants</Text>
        <Text style={{ color: TEXT, fontSize: 30, fontWeight: "300", letterSpacing: -0.6, marginTop: 4 }}>USD 3,545</Text>
      </Panel>
      <Panel style={{ paddingVertical: space.sm }}>
        <View style={{ flexDirection: "row", alignItems: "center", gap: space.md }}>
          <IconTile product="worth" size={36} />
          <View style={{ flex: 1 }}>
            <Line left="Valuation for a bank" sub="3 bed cluster · due Friday" right={<Pill label="Assigned" tone="good" />} />
          </View>
        </View>
      </Panel>
    </View>
  );
}

function DevHero() {
  // A small stand plan: mostly available, a few held and sold.
  const plan = ["a", "a", "r", "a", "s", "a", "a", "r", "a", "s", "a", "a", "a", "a", "s", "a"];
  const look = { a: { bg: "rgba(155,216,61,0.16)", line: GREEN }, r: { bg: `${AMBER}22`, line: AMBER }, s: { bg: "rgba(255,255,255,0.14)", line: "rgba(255,255,255,0.28)" } } as const;
  return (
    <View style={{ width: "100%", maxWidth: HERO_WIDTH, gap: space.md }}>
      <Panel>
        <Header product="dev" title="Madokero Gardens" />
        <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 6 }}>
          {plan.map((p, i) => (
            <View
              key={i}
              style={{ width: "22.5%", aspectRatio: 1.6, borderRadius: radius.sm, backgroundColor: look[p as keyof typeof look].bg, borderWidth: 1, borderColor: look[p as keyof typeof look].line, alignItems: "center", justifyContent: "center" }}
            >
              <Text style={{ color: TEXT, fontSize: font.xs, fontWeight: "600" }}>{101 + i}</Text>
            </View>
          ))}
        </View>
      </Panel>
      <Panel style={{ paddingVertical: space.sm }}>
        <View style={{ flexDirection: "row", alignItems: "center", gap: space.md }}>
          <IconTile product="media" size={36} />
          <View style={{ flex: 1 }}>
            <Line left="Flyer ready to share" sub="From the Borrowdale listing" right={<Pill label="New" tone="good" />} />
          </View>
        </View>
      </Panel>
    </View>
  );
}
