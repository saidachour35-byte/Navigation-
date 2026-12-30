import {
  ArrowUp,
  ArrowUpRight,
  CornerUpLeft,
  CornerUpRight,
  Flag,
  GitFork,
  GitMerge,
  MoveUpLeft,
  MoveUpRight,
  Navigation,
  RotateCcw,
  Undo2,
} from 'lucide-react';
import { ManeuverType } from '../types/navigation';

interface ManeuverIconProps {
  type: ManeuverType;
  className?: string;
  strokeWidth?: number;
}

export function ManeuverIcon({ type, className = 'w-7 h-7', strokeWidth = 2.4 }: ManeuverIconProps) {
  switch (type) {
    case 'left':
    case 'sharp-left':
      return <CornerUpLeft className={className} strokeWidth={strokeWidth} />;
    case 'right':
    case 'sharp-right':
      return <CornerUpRight className={className} strokeWidth={strokeWidth} />;
    case 'slight-left':
    case 'fork-left':
      return <MoveUpLeft className={className} strokeWidth={strokeWidth} />;
    case 'slight-right':
    case 'fork-right':
      return <MoveUpRight className={className} strokeWidth={strokeWidth} />;
    case 'off-ramp':
      return <ArrowUpRight className={className} strokeWidth={strokeWidth} />;
    case 'on-ramp':
      return <GitFork className={className} strokeWidth={strokeWidth} />;
    case 'merge':
      return <GitMerge className={className} strokeWidth={strokeWidth} />;
    case 'uturn':
      return <Undo2 className={className} strokeWidth={strokeWidth} />;
    case 'roundabout':
      return <RotateCcw className={className} strokeWidth={strokeWidth} />;
    case 'arrive':
      return <Flag className={className} strokeWidth={strokeWidth} />;
    case 'depart':
      return <Navigation className={className} strokeWidth={strokeWidth} />;
    case 'straight':
    default:
      return <ArrowUp className={className} strokeWidth={strokeWidth} />;
  }
}
