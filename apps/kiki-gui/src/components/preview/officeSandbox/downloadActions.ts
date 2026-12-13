import { createContext } from 'react';

export type OfficeDownloadAction = () => void;
export const OfficeDownloadActions = createContext<Map<string, OfficeDownloadAction> | undefined>(undefined);
