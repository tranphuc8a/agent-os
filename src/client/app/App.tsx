import { BrowserRouter } from "react-router-dom";
import { AppProviders } from "../ui/AppProviders.js";
import { LazyAppRoutes } from "./LazyAppRoutes.js";

export function App() {
  return (
    <AppProviders>
      <BrowserRouter>
        <LazyAppRoutes />
      </BrowserRouter>
    </AppProviders>
  );
}
