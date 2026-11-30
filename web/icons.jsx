import React from 'react';

const paths = {
  Layers: 'M12 3 3 7.5l9 4.5 9-4.5L12 3ZM3 12l9 4.5 9-4.5M3 16.5l9 4.5 9-4.5',
  LayoutDashboard: 'M3 3h7v9H3zM14 3h7v5h-7zM3 16h7v5H3zM14 12h7v9h-7z',
  KeyRound: 'M15 3a6 6 0 0 0-5.7 7.9L3 17.2V21h4v-3h3v-3l1.8-1.8A6 6 0 1 0 15 3Zm2 5h.01',
  SlidersHorizontal: 'M3 6h5m4 0h9M3 12h9m4 0h5M3 18h3m4 0h11M8 3v6m8 0v6M6 15v6',
  Wallet: 'M20 8V6a2 2 0 0 0-2-2H5a2 2 0 0 0-2 2v12a2 2 0 0 0 2 2h15v-5m1-7h-7a3.5 3.5 0 0 0 0 7h7zm-6 3.5h.01',
  BookOpen: 'M12 6v15M3 5c3-1 6-1 9 1 3-2 6-2 9-1v14c-3-1-6-1-9 2-3-3-6-3-9-2z',
  ShieldCheck: 'm12 3 8 3v6c0 5-5 8-8 9-3-1-8-4-8-9V6zm-3 9 2 2 4-4',
  ChevronRight: 'm9 18 6-6-6-6',
  ChevronDown: 'm6 9 6 6 6-6',
  Menu: 'M3 6h18M3 12h18M3 18h18',
  LogOut: 'M10 4H4v16h6m5-4 4-4-4-4m4 4H9',
  Plus: 'M12 5v14M5 12h14',
  Activity: 'M2 12h5l3-7 4 14 3-7h5',
  Box: 'm12 3 9 5v8l-9 5-9-5V8zm-9 5 9 5 9-5m-9 5v8',
  Image: 'M3 3h18v18H3zM3 16l5-5 4 4 3-3 6 6m-5-10h.01',
  Zap: 'm13 2-9 12h7l-1 8 10-12h-7z',
  TriangleAlert: 'm12 3 10 18H2zM12 9v4m0 4h.01',
  Check: 'm5 12 4 4L19 6',
  Clock3: 'M22 12a10 10 0 1 1-20 0 10 10 0 1 1 20 0ZM12 7v5h4',
  X: 'm6 6 12 12M18 6 6 18',
  Copy: 'M8 8h12v12H8zM16 4H4v12',
  Trash: 'M4 7h16m-10 4v6m4-6v6M6 7l1 13h10l1-13M9 7V4h6v3',
  UploadCloud: 'M7 18H6a4.5 4.5 0 1 1 1-9 5 5 0 0 1 9.6 1.5A3.8 3.8 0 1 1 18 18h-1m-5 3v-9m-4 4 4-4 4 4',
  Download: 'M12 3v12m-4-4 4 4 4-4M4 16v4h16v-4',
  Eye: 'M2 12s4-6 10-6 10 6 10 6-4 6-10 6-10-6-10-6zm13 0a3 3 0 1 1-6 0 3 3 0 1 1 6 0z',
  Sparkles: 'm12 3 2.3 6.7L21 12l-6.7 2.3L12 21l-2.3-6.7L3 12l6.7-2.3zM5 3v4M3 5h4m13 12v4m-2-2h4',
  Terminal: 'M3 5h18v14H3zM7 9l3 3-3 3m6 0h4',
  Wifi: 'M3 9a15 15 0 0 1 18 0M6 12a10 10 0 0 1 12 0m-9 3a5 5 0 0 1 6 0m-3 4h.01',
  Crop: 'M6 2v16h16M2 6h16v16',
  Maximize: 'M9 3H3v6m12-6h6v6M3 15v6h6m12-6v6h-6',
  Gauge: 'M4 18a9 9 0 1 1 16 0H4Zm8-2 4-5',
  Repeat: 'M4 7h15l-3-3m3 3-3 3m4 7H5l3-3m-3 3 3 3',
};

function icon(name) {
  const Icon = ({ size = 20, strokeWidth = 1.8, ...props }) => <svg viewBox="0 0 24 24" width={size} height={size} fill="none"
    stroke="currentColor" strokeWidth={strokeWidth} strokeLinecap="round" strokeLinejoin="round" aria-hidden="true" {...props}>
    <path d={paths[name]} />
  </svg>;
  return Icon;
}

export const Layers = icon('Layers'), LayoutDashboard = icon('LayoutDashboard'), KeyRound = icon('KeyRound'),
  SlidersHorizontal = icon('SlidersHorizontal'), Wallet = icon('Wallet'), BookOpen = icon('BookOpen'),
  ShieldCheck = icon('ShieldCheck'), ChevronRight = icon('ChevronRight'), ChevronDown = icon('ChevronDown'),
  Menu = icon('Menu'), LogOut = icon('LogOut'), Plus = icon('Plus'), Activity = icon('Activity'), Box = icon('Box'),
  Image = icon('Image'), Zap = icon('Zap'), TriangleAlert = icon('TriangleAlert'), Check = icon('Check'),
  Clock3 = icon('Clock3'), X = icon('X'), Copy = icon('Copy'), Trash = icon('Trash'), UploadCloud = icon('UploadCloud'),
  Download = icon('Download'), Eye = icon('Eye'), Sparkles = icon('Sparkles'), Terminal = icon('Terminal'),
  Wifi = icon('Wifi'), Crop = icon('Crop'), Maximize = icon('Maximize'), Gauge = icon('Gauge'), Repeat = icon('Repeat');
