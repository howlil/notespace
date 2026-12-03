import { createFileRoute, Outlet } from "@tanstack/react-router";

export const Route = createFileRoute("/cards")({
  ssr: false,
  component: CardsLayout,
});

function CardsLayout() {
  return <Outlet />;
}
