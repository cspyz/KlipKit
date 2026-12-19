import { type FC, useId } from "react";
import { cn } from "@/utils/cn";

interface KlipKitLogoProps {
  className?: string;
  size?: number;
}

/**
 * KlipKit 双弧叠卡与状态圆点渐变标志，与桌面端主应用图标保持一致。
 */
const KlipKitLogo: FC<KlipKitLogoProps> = (props) => {
  const { className, size = 24 } = props;
  const gradientId = useId();

  return (
    <svg
      aria-label="KlipKit"
      className={cn("shrink-0", className)}
      height={size}
      role="img"
      viewBox="0 0 36 36"
      width={size}
      xmlns="http://www.w3.org/2000/svg"
    >
      <defs>
        <linearGradient id={gradientId} x1="0%" x2="100%" y1="0%" y2="100%">
          <stop offset="0%" stopColor="#0DA8F7" />
          <stop offset="50%" stopColor="#397DF4" />
          <stop offset="100%" stopColor="#675CEB" />
        </linearGradient>
      </defs>
      <path
        d="M 18 0 C 34.5 0 36 1.5 36 18 C 36 34.5 34.5 36 18 36 C 1.5 36 0 34.5 0 18 C 0 1.5 1.5 0 18 0 Z"
        fill={`url(#${gradientId})`}
      />
      <path
        d="M 7.17 22.08 A 15.82 15.82 0 0 1 28.48 21.76"
        fill="none"
        stroke="#FFFFFF"
        strokeLinecap="round"
        strokeOpacity={0.62}
        strokeWidth={3.1}
      />
      <path
        d="M 7.17 15.68 A 15.82 15.82 0 0 1 28.83 15.68"
        fill="none"
        stroke="#FFFFFF"
        strokeLinecap="round"
        strokeWidth={3.1}
      />
      <circle cx={27.56} cy={22.29} fill="#FFFFFF" r={3.55} />
      <circle cx={27.56} cy={22.29} fill="#26D084" r={2.45} />
    </svg>
  );
};

export default KlipKitLogo;
