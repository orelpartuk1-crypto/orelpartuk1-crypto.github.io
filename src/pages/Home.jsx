import { useMemo, useRef, useState } from 'react'
import { Link, useNavigate } from 'react-router-dom'
import { useAuth } from '../context/AuthContext'
import { useCategories } from '../hooks/useCategories'
import { useExpenses } from '../hooks/useExpenses'
import { useMoney } from '../hooks/useMoney'
import { useAccounts } from '../hooks/useAccounts'
import { useRecurring } from '../hooks/useRecurring'
import { useDates } from '../hooks/useDates'
import { useBudgets } from '../hooks/useBudgets'
import { useSettlements } from '../hooks/useSettlements'
import { useIntro } from '../hooks/useIntro'
import { useOutbox } from '../hooks/useOutbox'
import { byCategory, settlement, myShareOfShared, summarize, onlySpending } from '../lib/calc'
import { upcomingPayments, buildAlerts } from '../lib/upcoming'
import { setPendingScan } from '../lib/pendingScan'
import MerchantLogo from '../components/MerchantLogo'
import { categoryMeta } from '../lib/categories'
import { money, monthLabel, dayLabel } from '../lib/format'
import { t } from '../lib/i18n'
import TopBar from '../components/TopBar'
import AlertBell from '../components/AlertBell'
import ReceiptViewer from '../components/ReceiptViewer'
import MovementSheet from '../components/MovementSheet'
import SkeletonRows from '../components/SkeletonRows'
import { Avatar } from './Profile'
import { Screen, Stagger, Item, Tap, Counter, Meter, motion } from '../components/motion'

const isThisMonth = (d) => {
  const n = new Date()
  return d.getFullYear() === n.getFullYear() && d.getMonth() === n.getMonth()
}

const greeting = () => {
  const h = new Date().getHours()
  if (h < 5) return t('Good night')
  if (h < 12) return t('Good morning')
  if (h < 18) return t('Good afternoon')
  return t('Good evening')
}

// Three questions, in the order they get asked: how did this month go, what
// just happened, and what's about to happen.
export default function Home() {
  const nav = useNavigate()
  const { members, user, profile, myIncome } = useAuth()
  const [monthDate, setMonthDate] = useState(new Date())

  const { expenses: all, loading } = useExpenses(monthDate)
  const { bonuses } = useMoney(monthDate)
  const { accounts } = useAccounts()
  const { items: recurringItems } = useRecurring()
  const { dates } = useDates()
  const { shared: sharedBudgets, personal: personalBudgets } = useBudgets()
  const { notSpending } = useCategories()
  const { rows: settlements } = useSettlements()
  const { shouldOffer: offerIntro } = useIntro()
  const { waiting, online } = useOutbox()

  const [receipt, setReceipt] = useState(null)
  const [movement, setMovement] = useState(null)
  // Tapping Income / Expenses on the hero card narrows Recent below to just
  // that direction — null means show both, which is the default.
  const [dirFilter, setDirFilter] = useState(null) // 'in' | 'out' | null
  const scanInputRef = useRef(null)

  const shiftMonth = (d) => setMonthDate((m) => new Date(m.getFullYear(), m.getMonth() + d, 1))
  const atCurrentMonth = isThisMonth(monthDate)
  const nameOf = (id) => (id === user?.id ? t('You') : members.find((m) => m.id === id)?.display_name || '—')
  const accountName = (id) => accounts.find((a) => a.id === id)?.name || null

  const mine = useMemo(() => all.filter((e) => e.scope === 'private' && e.paid_by === user?.id), [all, user?.id])
  const shared = useMemo(() => all.filter((e) => e.scope === 'shared'), [all])
  // Business spending is money that actually left your account this month.
  // It may be tax-deductible later, but "deductible" is not "free" — and
  // business INCOME was already being counted on the income side, so leaving
  // these out made the same money asymmetric: earnings in, costs invisible.
  const business = useMemo(
    () => all.filter((e) => e.scope === 'business' && e.paid_by === user?.id),
    [all, user?.id]
  )

  // 1 — What did this month actually do to my money.
  //
  // `myIncome` (Settings → Salary) and an active recurring income item are two
  // ways of declaring the same paycheck, and both used to get added together:
  // set a salary there, save it as recurring income during the get-to-know
  // flow, and the app silently doubled it (3500 declared + 3500 materialized
  // = 7000 shown). Once a recurring income item exists, IT is the real
  // transaction — it appears in Movements, moves the day you said, and is what
  // "myBonuses" already sums below — so the declared figure steps aside rather
  // than stacking on top of it.
  const hasRecurringIncome = recurringItems.some((r) => r.kind === 'income' && r.active)
  const balance = useMemo(() => {
    const myBonuses = bonuses.filter((b) => b.owner === user?.id).reduce((t, b) => t + Number(b.amount), 0)
    const income = (hasRecurringIncome ? 0 : myIncome || 0) + myBonuses
    const spent =
      summarize(onlySpending(mine, notSpending)).total +
      summarize(onlySpending(business, notSpending)).total +
      myShareOfShared(onlySpending(shared, notSpending), user?.id)
    return { income, spent, saved: income - spent, pct: income > 0 ? ((income - spent) / income) * 100 : null }
  }, [bonuses, myIncome, hasRecurringIncome, mine, business, shared, user?.id, notSpending])

  // 2 — Everything YOU moved, money out and money in together, newest first —
  // private, shared or business alike. Your partner's own movements belong on
  // Movements, not squeezed into your glance-at-it preview.
  const movements = useMemo(() => {
    const visible = all.filter((e) => e.paid_by === user?.id)
    const out = visible.map((e) => ({
      id: `e-${e.id}`,
      type: 'expense',
      direction: 'out',
      label: e.note || e.category,
      amount: Number(e.amount),
      date: e.spent_at,
      category: e.category,
      scope: e.scope,
      spend_type: e.spend_type,
      paid_by: e.paid_by,
      owed_amount: e.owed_amount,
      items: e.items,
      receipt_path: e.receipt_path,
      account_id: e.account_id,
      viewerId: user?.id,
      raw: e,
    }))
    const inn = bonuses
      .filter((b) => b.owner === user?.id)
      .map((b) => ({
        id: `i-${b.id}`,
        type: 'income',
        direction: 'in',
        label: b.note || b.bonus_type || t('Income'),
        amount: Number(b.amount),
        date: b.month,
        account_id: b.account_id,
        viewerId: user?.id,
        raw: b,
      }))
    return [...out, ...inn].sort((a, b) => String(b.date).localeCompare(String(a.date)))
  }, [all, bonuses, user?.id])

  // What Recent actually renders — everything, or just one direction when
  // Income/Expenses on the hero card above is tapped.
  const shownMovements = useMemo(
    () => (dirFilter ? movements.filter((m) => m.direction === dirFilter) : movements),
    [movements, dirFilter]
  )

  // 3 — What is still to come, in or out. A week was too tight to ever catch
  // a salary or a quarterly charge — 25 days reaches into next month too.
  const due = useMemo(
    () => upcomingPayments({ recurring: recurringItems, dates, myId: user?.id, withinDays: 25 }),
    [recurringItems, dates, user?.id]
  )

  const alerts = useMemo(() => {
    const spendByCategory = Object.fromEntries(byCategory(shared).map((c) => [c.category, c.total]))
    const built = buildAlerts({
      budgetMap: { ...sharedBudgets, ...personalBudgets },
      spendByCategory,
      upcoming: due,
      settle: settlement(shared, members, settlements),
      nameOf,
      myId: user?.id,
    })
    // The intro questionnaire waits here rather than opening itself. It is an
    // offer you come back to when you feel like it — an unbidden wall of
    // questions on launch is the fastest way to make someone close an app.
    // Dismissing it in the bell hides it for this device; "Not now" inside the
    // flow snoozes it properly, for everyone, for a week.
    return offerIntro
      ? [
          {
            id: 'intro-offer',
            tone: 'info',
            title: t('Tell me about your money'),
            body: t('Five short questions so every screen has your real numbers in it.'),
            to: '/intro',
            cta: t('Start →'),
          },
          ...built,
        ]
      : built
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [shared, sharedBudgets, personalBudgets, due, members, settlements, user?.id, offerIntro])

  const saved = balance.saved
  const over = saved < 0

  return (
    <div className="pb-28">
      <TopBar
        title={`${greeting()}, ${(profile?.display_name || '').split(' ')[0]}`}
        subtitle={new Intl.DateTimeFormat('en-GB', { weekday: 'long', day: 'numeric', month: 'long' }).format(new Date())}
        wrap
        right={
          <div className="flex shrink-0 items-center gap-2">
            <AlertBell alerts={alerts} />
            <input
              ref={scanInputRef}
              type="file"
              accept="image/*"
              capture="environment"
              className="hidden"
              onChange={(e) => {
                const f = e.target.files?.[0]
                if (f) { setPendingScan(f); nav('/scan') }
              }}
            />
            <Tap
              onClick={() => scanInputRef.current?.click()}
              className="flex h-10 w-10 shrink-0 items-center justify-center rounded-full bg-brand-500 text-white shadow-fab"
              aria-label={t('Scan receipt')}
            >
              <svg viewBox="0 0 24 24" className="h-5 w-5" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
                <path d="M4 8h3l2-2h6l2 2h3v11H4z" /><circle cx="12" cy="13" r="3.2" />
              </svg>
            </Tap>
            {/* Business already has a proper entry point on Wealth ("Business
                tax" card) — no need to duplicate it here, and one fewer icon
                keeps this row from crowding the bell off a narrow screen. */}
            <Tap onClick={() => nav('/profile')} className="shrink-0 rounded-full" aria-label={t('Profile')}>
              <Avatar name={profile?.display_name} size={40} />
            </Tap>
          </div>
        }
      />

      <Screen className="mx-auto max-w-md px-4 space-y-4">
        {/* Anything logged without a connection is on the phone, not on the
            server. Saying so plainly beats letting someone assume it synced
            and discover otherwise later. It clears itself once the queue
            drains. */}
        {waiting > 0 && (
          <Item className="flex items-center gap-3 rounded-2xl bg-amber-50 px-4 py-3 text-amber-800">
            <span className="text-lg">{online ? '🔄' : '📴'}</span>
            <span className="min-w-0 flex-1 text-sm font-medium">
              {online
                ? t('{n} waiting to sync…', { n: waiting })
                : t('{n} saved on this phone — they’ll sync when you’re back online.', { n: waiting })}
            </span>
          </Item>
        )}
        {/* Month */}
        <div className="flex items-center justify-between">
          <Tap onClick={() => shiftMonth(-1)} className="flex h-10 w-10 items-center justify-center rounded-full bg-white shadow-card" aria-label={t('Previous month')}>
            <svg viewBox="0 0 24 24" className="h-5 w-5" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round"><path d="m15 18-6-6 6-6" /></svg>
          </Tap>
          <span className="rounded-full bg-white px-6 py-2.5 font-semibold shadow-card">{monthLabel(monthDate)}</span>
          <Tap onClick={() => !atCurrentMonth && shiftMonth(1)} disabled={atCurrentMonth}
            className="flex h-10 w-10 items-center justify-center rounded-full bg-white shadow-card disabled:opacity-30" aria-label={t('Next month')}>
            <svg viewBox="0 0 24 24" className="h-5 w-5" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round"><path d="m9 18 6-6-6-6" /></svg>
          </Tap>
        </div>

        {/* 1 — Saved this month */}
        <div className={`rounded-xl3 p-5 text-center ${over ? 'bg-rose-100' : 'bg-mint-200'}`}>
          <p className={`label mb-0 ${over ? 'text-rose-700/70' : 'text-brand-700/70'}`}>
            {over ? t('Overspent this month') : t('Saved this month')}
          </p>
          <p className={`figure mt-1 ${over ? 'text-rose-700' : 'text-brand-700'}`}>
            {over ? '−' : '+'}<Counter id="home-saved" ready={!loading} value={Math.abs(saved)} format={(n) => money(n)} />
          </p>
          {balance.pct != null && (
            <motion.span
              initial={{ scale: 0.9, opacity: 0 }}
              animate={{ scale: 1, opacity: 1 }}
              transition={{ delay: 0.35 }}
              className={`mt-2 inline-block rounded-full px-3 py-1 text-sm font-semibold ${over ? 'bg-white/60 text-rose-700' : 'bg-white/60 text-brand-700'}`}
            >
              {t('{pct}% of your income', { pct: Math.round(balance.pct) })}
            </motion.span>
          )}

          {/* Tapping either side filters Recent below to just that
              direction; tapping the active one again clears it. */}
          <div className={`mt-4 grid grid-cols-2 divide-x border-t pt-3 ${over ? 'divide-rose-300/60 border-rose-300/60' : 'divide-brand-500/15 border-brand-500/15'}`}>
            <button
              onClick={() => setDirFilter((d) => (d === 'in' ? null : 'in'))}
              className={`rounded-xl2 py-1 transition-transform duration-100 active:scale-[0.96] ${dirFilter === 'in' ? 'bg-white/60' : ''}`}
            >
              <p className="text-xs font-medium text-muted">{t('Income')}</p>
              <p className="tnum font-bold text-earn">{money(balance.income)}</p>
            </button>
            <button
              onClick={() => setDirFilter((d) => (d === 'out' ? null : 'out'))}
              className={`rounded-xl2 py-1 transition-transform duration-100 active:scale-[0.96] ${dirFilter === 'out' ? 'bg-white/60' : ''}`}
            >
              <p className="text-xs font-medium text-muted">{t('Expenses')}</p>
              <p className="tnum font-bold text-spend">{money(balance.spent)}</p>
            </button>
          </div>

          {/* Rises into view on a fresh open — there's nothing to compare
              against yet, so that reads as a reveal, not as growth. Logging
              a new expense and landing back here is a real decrease, and
              Meter remembers where it last sat so *that* specifically
              animates downward — money going down, exactly when it did. */}
          {balance.income > 0 && (
            <Meter
              id="home-saved-bar"
              ready={!loading}
              ratio={(balance.saved / balance.income) * 100}
              className="mt-3 h-2 w-full overflow-hidden rounded-full bg-white/50"
              barClassName={`h-full rounded-full ${over ? 'bg-rose-500' : 'bg-brand-500'}`}
            />
          )}
        </div>

        {/* 2 — Recent movements */}
        <Item className="card">
          <div className="flex items-baseline justify-between">
            <h2 className="label mb-0">
              {dirFilter === 'in' ? t('Recent income') : dirFilter === 'out' ? t('Recent expenses') : t('Recent')}
            </h2>
            <Link to="/movements" className="text-sm font-semibold text-brand-600">{t('View all →')}</Link>
          </div>

          {loading && shownMovements.length === 0 && <SkeletonRows />}
          {!loading && shownMovements.length === 0 && (
            <p className="py-8 text-center text-muted">
              {dirFilter === 'in'
                ? t('No income logged in {month} yet.', { month: monthLabel(monthDate) })
                : dirFilter === 'out'
                  ? t('Nothing spent in {month} yet.', { month: monthLabel(monthDate) })
                  : t('Nothing logged in {month} yet.', { month: monthLabel(monthDate) })}
            </p>
          )}

          <Stagger className="divide-y divide-slate-100">
            {shownMovements.slice(0, 4).map((m) => {
              const meta = m.direction === 'in' ? { emoji: '💰', color: '#0f7a3e' } : categoryMeta(m.category)
              return (
                <Item key={m.id}>
                  <button type="button" onClick={() => setMovement(m)} className="flex w-full items-center gap-3 rounded-xl px-1 py-2.5 text-left transition-transform duration-100 active:scale-[0.98] active:bg-slate-100">
                    <MerchantLogo
                      name={m.direction === 'in' ? null : m.label}
                      size={40}
                      fallback={
                        <span className="flex h-10 w-10 shrink-0 items-center justify-center rounded-full text-base" style={{ backgroundColor: meta.color + '22' }}>
                          {meta.emoji}
                        </span>
                      }
                    />
                    <span className="min-w-0 flex-1">
                      <span className="block truncate font-medium">{m.label}</span>
                      <span className="block text-xs text-muted">
                        {m.category ? `${m.category} · ` : ''}{dayLabel(m.date)}
                      </span>
                    </span>
                    <span className={`tnum shrink-0 font-semibold ${m.direction === 'in' ? 'text-earn' : 'text-spend'}`}>
                      {m.direction === 'in' ? '+' : '−'}{money(m.amount)}
                    </span>
                  </button>
                </Item>
              )
            })}
          </Stagger>
        </Item>

        {/* 3 — Upcoming */}
        <Item className="card">
            <div className="flex items-baseline justify-between">
              <h2 className="label mb-0">{t('Coming up')}</h2>
              <Link to="/upcoming" className="text-sm font-semibold text-brand-600">{t('View all →')}</Link>
            </div>
          {due.length === 0 ? (
            <p className="py-6 text-center text-sm text-muted">
              {t('Nothing due in the next 25 days. Rent and monthly charges appear here as their date comes round.')}
            </p>
          ) : (
            <Stagger className="divide-y divide-slate-100">
              {due.slice(0, 4).map((u) => (
                <Item key={u.id}>
                  <div className="flex items-center gap-3 py-2.5">
                    <span className="flex h-10 w-10 shrink-0 items-center justify-center rounded-full bg-slate-50 text-base">
                      {u.kind === 'date' ? '🎁' : u.direction === 'in' ? '💰' : '🔁'}
                    </span>
                    <span className="min-w-0 flex-1">
                      <span className="block truncate font-medium">{u.label}</span>
                      <span className="block text-xs text-muted">
                        {u.days === 0 ? t('Today') : u.days === 1 ? t('Tomorrow') : t('In {n} days', { n: u.days })} · {dayLabel(u.date)}
                      </span>
                    </span>
                    {u.amount > 0 && (
                      <span className={`tnum shrink-0 font-semibold ${u.direction === 'in' ? 'text-earn' : 'text-muted'}`}>
                        {u.direction === 'in' ? '+' : '−'}{money(u.amount)}
                      </span>
                    )}
                  </div>
                </Item>
              ))}
            </Stagger>
          )}
        </Item>
      </Screen>

      <MovementSheet
        movement={movement}
        accountName={movement ? accountName(movement.account_id) : null}
        nameOf={nameOf}
        onClose={() => setMovement(null)}
        onReceipt={(raw) => { setMovement(null); setReceipt(raw) }}
      />
      {receipt && <ReceiptViewer expense={receipt} onClose={() => setReceipt(null)} />}
    </div>
  )
}
