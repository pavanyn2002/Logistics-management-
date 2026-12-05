import { Navigate, Route, Routes } from 'react-router-dom';
import { useUser } from '../auth';
import { LangProvider } from '../lib/i18n';
import { DriverAccount } from './Account';
import { DriverLayout } from './Layout';
import { RouteToday } from './RouteToday';
import { Offers, Payments } from './Supplier';
import { TripScreen } from './TripScreen';
import { MyTrips } from './Trips';

export default function DriverApp() {
  const user = useUser();
  const supplier = user.role === 'SUPPLIER';
  return (
    <LangProvider>
      <Routes>
        <Route element={<DriverLayout />}>
          <Route index element={<MyTrips />} />
          <Route path="trips/:id" element={<TripScreen />} />
          <Route path="route" element={<RouteToday />} />
          {supplier && <Route path="offers" element={<Offers />} />}
          {supplier && <Route path="payments" element={<Payments />} />}
          <Route path="account" element={<DriverAccount />} />
          <Route path="*" element={<Navigate to="/" replace />} />
        </Route>
      </Routes>
    </LangProvider>
  );
}
