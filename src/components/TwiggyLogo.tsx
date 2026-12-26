export function TwiggyLogo({
  size = "md",
}: {
  size?: "sm" | "md" | "lg";
}) {
  const dims =
    size === "sm"
      ? "h-8 w-8 rounded-xl"
      : size === "lg"
        ? "h-12 w-12 rounded-2xl"
        : "h-10 w-10 rounded-xl";

  return (
    <div
      className={`${dims} relative flex shrink-0 items-center justify-center bg-gradient-to-br from-[#E85A1B] to-[#C8430D] text-white shadow-sm ring-1 ring-black/5`}
      aria-hidden="true"
    >
      <svg
        viewBox="0 0 32 32"
        className="h-[62%] w-[62%]"
        fill="none"
        xmlns="http://www.w3.org/2000/svg"
      >
        <path
          d="M16 4.5C14.7 4.5 13.7 5.5 13.7 6.8C13.7 7.1 13.8 7.4 13.9 7.7C8.9 8.7 5.2 13.1 5.2 18.4V20.5H26.8V18.4C26.8 13.1 23.1 8.7 18.1 7.7C18.2 7.4 18.3 7.1 18.3 6.8C18.3 5.5 17.3 4.5 16 4.5Z"
          fill="white"
          fillOpacity="0.96"
        />
        <path
          d="M10.5 17.5C11.3 14.3 13.7 12.2 16.9 11.8C15.9 14.2 14.1 16.4 10.5 17.5Z"
          fill="#1B4D3E"
        />
        <rect
          x="4"
          y="22.8"
          width="24"
          height="3.2"
          rx="1.6"
          fill="white"
          fillOpacity="0.94"
        />
      </svg>
    </div>
  );
}
