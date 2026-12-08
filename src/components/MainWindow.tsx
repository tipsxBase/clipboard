/**
 * MainWindow - React Component
 *
 * Main clipboard management window router provider.
 */
import { RouterProvider } from 'react-router-dom';
import memoryRouter from '@/router/route';

export function MainWindow() {
  return <RouterProvider router={memoryRouter} />;
}

export default MainWindow;