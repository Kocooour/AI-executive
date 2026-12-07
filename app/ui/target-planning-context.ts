"use client";
import {createContext} from "react";
/** v28: the ✦ suggestion and Someday reads are separately gated (default off). */
export const PlanningReadContext=createContext<boolean>(false);
/** v28: project completion exists (a task added to a completed project reopens it and says so). */
export const ProjectCompleteContext=createContext<boolean>(false);
