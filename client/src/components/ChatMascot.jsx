export default function ChatMascot({ className, style }) {
  return (
    <svg className={className} style={style} viewBox="0 0 180 170" role="presentation">
      <ellipse className="mascot-shadow" cx="91" cy="151" rx="43" ry="8" />
      <path className="mascot-arm mascot-wave" d="M133 77c14-4 14-17 22-24" />
      <circle className="mascot-hand" cx="157" cy="49" r="8" />
      <path
        className="mascot-body"
        d="M48 59C42 37 58 22 77 27 91 8 118 16 123 37c22 1 34 19 29 40 14 17 10 40-6 51-6 23-31 31-51 23-22 13-48 1-51-21-19-14-17-40-1-52 0-7 2-13 5-19Z"
      />
      <path className="mascot-belly" d="M61 111c12 20 48 24 65 1-3 25-18 33-34 31-17 0-29-10-31-32Z" />
      <circle className="mascot-eye" cx="76" cy="76" r="4" />
      <circle className="mascot-eye" cx="113" cy="76" r="4" />
      <circle className="mascot-cheek" cx="62" cy="91" r="6" />
      <circle className="mascot-cheek" cx="128" cy="91" r="6" />
      <path className="mascot-smile" d="M83 91c5 7 15 7 20 0" />
      <path className="mascot-antenna" d="M91 22V12" />
      <circle className="mascot-antenna-dot" cx="91" cy="9" r="4" />
    </svg>
  );
}
