import { ArrowRight, CalendarClock, CheckCheck, Inbox, Plus, Trophy, Vote } from "lucide-react"
import type { ReactNode } from "react"
import { Link } from "react-router"

import { isLive, isMock } from "@/api/mode"
import { MockBadge } from "@/components/common/mock-badge"
import { EmptyState, PageHeader, SectionTitle } from "@/components/common/page-header"
import { Button } from "@/components/ui/button"
import { Card, CardContent } from "@/components/ui/card"
import { Skeleton } from "@/components/ui/skeleton"
import { useAdminContext } from "@/features/admin/common"
import { LiveIndicator, StatusBadge } from "@/features/elections/election-meta"
import { OpenElection } from "@/features/elections/open-election"
import { dateTime, percent, relativeTime } from "@/lib/format"
import { useSession } from "@/lib/session"
import { cn } from "@/lib/utils"

import { useMyElections, useMyParticipations, useMyResults } from "./queries"

const SHOWS_RESULTS = isMock("elections") || isLive("results")

function greeting() {
  const h = new Date().getHours()
  return h < 12 ? "Good morning" : h < 18 ? "Good afternoon" : "Good evening"
}

export function ForYouPage() {
  const { user } = useSession()
  const { canManageElections } = useAdminContext()
  const elections = useMyElections()
  const participations = useMyParticipations()
  const results = useMyResults()

  const voted = new Set(participations.data?.map((p) => p.electionId))
  const open = (elections.data ?? [])
    .filter((e) => e.status === "open" && !voted.has(e.id))
    .sort((a, b) => a.closesAt.localeCompare(b.closesAt))
  const upcoming = (elections.data ?? []).filter((e) => e.status === "scheduled")
  const loading = elections.isPending || participations.isPending

  return (
    <div data-slot="home" className="space-y-8">
      <PageHeader
        title={`${greeting()}, ${user.name.split(" ")[0]}`}
        description="Elections, polls and surveys sent to your groups, newest deadlines first."
        mock={isMock("elections")}
        actions={
          (isMock("elections") || canManageElections) && (
            <>
              {isMock("elections") && <LiveIndicator />}
              {/* Managers land here too: the builder is in another panel. */}
              {canManageElections && (
                <Button asChild>
                  <Link to="/admin/elections/new">
                    <Plus /> New
                  </Link>
                </Button>
              )}
            </>
          )
        }
      />

      <div data-slot="stats" className={cn("grid gap-2 sm:gap-4", SHOWS_RESULTS ? "grid-cols-3" : "grid-cols-2")}>
        <Stat icon={<Inbox />} label="Waiting for your vote" value={loading ? undefined : open.length} tone="primary" />
        <Stat icon={<CheckCheck />} label="Votes cast" value={participations.data?.length} />
        {/* No invented number next to real ones. */}
        {SHOWS_RESULTS && (
          <Stat icon={<Trophy />} label="Results released" value={results.data?.length} />
        )}
      </div>

      <section className="space-y-3">
        <SectionTitle>Open for you</SectionTitle>
        {loading ? (
          <div className="grid gap-4 md:grid-cols-2">
            <Skeleton className="h-56 rounded-xl" />
            <Skeleton className="h-56 rounded-xl" />
          </div>
        ) : open.length === 0 ? (
          <EmptyState icon={<Vote className="size-5" />} title="You're all caught up">
            When an election, poll or survey is sent to one of your groups, it appears here.
          </EmptyState>
        ) : (
          <div data-slot="elections" className="grid gap-4 md:grid-cols-2">
            {open.map((e) => (
              <OpenElection key={e.id} election={e} />
            ))}
          </div>
        )}
      </section>

      <div data-slot="home-aside" className="grid gap-6 lg:grid-cols-2">
        {/* The server shows voters an election once it has opened. */}
        {isMock("elections") && <section className="space-y-3">
          <SectionTitle>Coming up</SectionTitle>
          <Card className="py-2">
            <CardContent className="divide-y px-0">
              {upcoming.length === 0 && <p className="px-6 py-4 text-sm text-muted-foreground">Nothing scheduled.</p>}
              {upcoming.map((e) => (
                <div key={e.id} className="flex items-center gap-3 px-6 py-3">
                  <span className="flex size-9 items-center justify-center rounded-lg bg-chart-5/12 text-info-strong">
                    <CalendarClock className="size-4" />
                  </span>
                  <div className="min-w-0 flex-1">
                    <p className="truncate text-sm font-medium">{e.title}</p>
                    <p className="text-xs text-muted-foreground">Opens {relativeTime(e.opensAt)} · {dateTime(e.opensAt)}</p>
                  </div>
                  <StatusBadge status={e.status} />
                </div>
              ))}
            </CardContent>
          </Card>
        </section>}

        <section className="space-y-3">
          <SectionTitle
            action={
              <Button variant="link" size="sm" asChild className="h-auto p-0">
                <Link to="/me/results">
                  All results <ArrowRight />
                </Link>
              </Button>
            }
          >
            <span className="flex items-center gap-2">
              Latest results {isMock("results") && <MockBadge />}
            </span>
          </SectionTitle>
          <Card className="py-2">
            <CardContent className="divide-y px-0">
              {results.data?.length === 0 && <p className="px-6 py-4 text-sm text-muted-foreground">Nothing released yet.</p>}
              {results.data?.slice(0, 5).map(({ election, result }) => (
                <Link
                  key={election.id}
                  to={`/me/results#${election.id}`}
                  className="flex items-center gap-3 px-6 py-3 transition-colors hover:bg-muted/50"
                >
                  <span className="flex size-9 items-center justify-center rounded-lg bg-primary/10 text-primary">
                    <Trophy className="size-4" />
                  </span>
                  <div className="min-w-0 flex-1">
                    <p className="truncate text-sm font-medium">{election.title}</p>
                    <p className="text-xs text-muted-foreground">
                      {result.releasedAt && `Released ${relativeTime(result.releasedAt)} · `}
                      {percent(result.turnout, result.eligible ?? election.eligibleCount)} turnout
                    </p>
                  </div>
                  <ArrowRight className="size-4 text-muted-foreground" />
                </Link>
              ))}
            </CardContent>
          </Card>
        </section>
      </div>
    </div>
  )
}

function Stat({ icon, label, value, tone }: { icon: ReactNode; label: string; value?: number; tone?: "primary" }) {
  return (
    <Card data-stat="" className="gap-0 py-4">
      <CardContent className="flex items-center gap-4 px-3 sm:px-5">
        <span
          data-slot="stat-icon"
          className={cn(
            "hidden size-10 shrink-0 items-center justify-center rounded-xl bg-muted sm:flex text-muted-foreground [&>svg]:size-5",
            tone === "primary" && "bg-primary text-primary-foreground shadow-sm shadow-primary/30",
          )}
        >
          {icon}
        </span>
        <div>
          {value === undefined ? (
            <Skeleton className="mb-1 h-7 w-10" />
          ) : (
            <p data-slot="stat-value" className="tabular text-2xl font-semibold tracking-tight">{value}</p>
          )}
          <p data-slot="stat-label" className="text-[11px] leading-tight text-muted-foreground sm:text-xs">{label}</p>
        </div>
      </CardContent>
    </Card>
  )
}
