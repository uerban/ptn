/** The arrive-by build's side of `arriveByEntry.ts`. */
import type { ComponentType } from "react";
import type { ArriveByResultsProps, ArriveByToolbarProps } from "./arriveByTypes.ts";
import { ArriveByToolbar as Toolbar } from "./ArriveByToolbar.tsx";
import { ArriveByResults as Results } from "./ArriveByResults.tsx";
import { useArriveByUi } from "./arriveByUiStore.ts";

export const ArriveByToolbar: ComponentType<ArriveByToolbarProps> | null = Toolbar;
export const ArriveByResults: ComponentType<ArriveByResultsProps> | null = Results;

export const useAppliedArriveBy = (): boolean => useArriveByUi((state) => state.appliedMs !== null);
