-- A planner can lock a stop so re-planning keeps it in place (task L30, PRD RTS-5).
ALTER TABLE "RouteStop" ADD COLUMN "locked" BOOLEAN NOT NULL DEFAULT false;
