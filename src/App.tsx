import { lazy, Suspense, useEffect, useState } from 'react';
import { getCurrentWindow } from '@tauri-apps/api/window';
import { TooltipProvider } from '@/components/ui/tooltip';
import { mainWindowFrame } from '@/lib/mainWindowFrame';

const MainWindow = lazy(() => import('./components/MainWindow'));
const PopupWindow = lazy(() => import('./features/popup/pages/PopupWindow'));
const ScrollingCaptureControls = lazy(() =>
  import('./features/screenshot/components/ScrollingCaptureControls').then((module) => ({
    default: module.ScrollingCaptureControls,
  }))
);
const RecordingControls = lazy(() => import('./features/screenshot/components/RecordingControls'));
const RecordingPreview = lazy(() => import('./features/screenshot/components/RecordingPreview'));
const ScreenshotWindow = lazy(() => import('./features/screenshot/pages/ScreenshotWindow'));
const ResizeHandles = lazy(() =>
  import('./components/ResizeHandles').then((module) => ({ default: module.ResizeHandles }))
);

type WindowType =
  | 'main'
  | 'popup'
  | 'screenshot'
  | 'recording-controls'
  | 'recording-preview'
  | 'scrolling-controls'
  | 'scrolling-actions'
  | 'scrolling-edge'
  | null;

export default function App() {
  const [windowType, setWindowType] = useState<WindowType>(null);
  const hasNativeMainWindowFrame = mainWindowFrame() !== 'custom';

  useEffect(() => {
    const detectWindow = async () => {
      try {
        const appWindow = getCurrentWindow();
        const label = appWindow.label;

        if (label === 'main') {
          setWindowType('main');
        } else if (label === 'popup') {
          setWindowType('popup');
        } else if (label === 'screenshot-recording-preview') {
          setWindowType('recording-preview');
        } else if (label === 'screenshot-recording-controls') {
          setWindowType('recording-controls');
        } else if (label === 'screenshot-scroll-controls') {
          setWindowType('scrolling-controls');
        } else if (label === 'screenshot-scroll-actions') {
          setWindowType('scrolling-actions');
        } else if (
          label.startsWith('screenshot-scroll-edge-') ||
          label.startsWith('screenshot-recording-edge-')
        ) {
          setWindowType('scrolling-edge');
        } else if (label.startsWith('screenshot')) {
          setWindowType('screenshot');
        } else {
          // Default to main window
          setWindowType('main');
        }
      } catch (e) {
        console.error('Failed to get window label:', e);
        setWindowType('main');
      }
    };

    detectWindow();
  }, []);

  // Loading state
  if (windowType === null) {
    return null;
  }

  // Route to correct window component
  const renderWindow = () => {
    switch (windowType) {
      case 'main':
        return <MainWindow />;
      case 'popup':
        return <PopupWindow />;
      case 'screenshot':
        return <ScreenshotWindow />;
      case 'recording-preview':
        return <RecordingPreview />;
      case 'recording-controls':
        return <RecordingControls />;
      case 'scrolling-controls':
        return <ScrollingCaptureControls />;
      case 'scrolling-actions':
        return <ScrollingCaptureControls actionsOnly />;
      case 'scrolling-edge':
        return <div className="h-screen w-screen bg-blue-500" aria-hidden />;
      default:
        return <MainWindow />;
    }
  };

  return (
    <TooltipProvider>
      <Suspense fallback={null}>
        {renderWindow()}
        {windowType === 'main' && !hasNativeMainWindowFrame && <ResizeHandles />}
      </Suspense>
    </TooltipProvider>
  );
}
