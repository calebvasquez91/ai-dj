import Link from "next/link";

export const metadata = {
  title: "Privacy Policy — Que DJ",
};

export default function PrivacyPage() {
  return (
    <div className="h-full overflow-y-auto overscroll-contain">
      {/* The body never scrolls (the app shell is a fixed-height frame), so this page scrolls itself: before, only the first screen of the policy could be read. */}
      <div className="min-h-full flex justify-center pt-[max(1.5rem,env(safe-area-inset-top))] pb-[max(1.5rem,env(safe-area-inset-bottom))] pl-[max(1.5rem,env(safe-area-inset-left))] pr-[max(1.5rem,env(safe-area-inset-right))]">
      <div className="card w-full max-w-2xl p-8 max-sm:p-5 flex flex-col gap-6 my-8">
        <div className="flex flex-col gap-2">
          <span className="text-2xl wordmark">Que DJ</span>
          <h1 className="text-2xl heading">Privacy Policy</h1>
          <p className="text-xs text-muted">Last updated November 19, 2026</p>
        </div>

        <section className="flex flex-col gap-2">
          <h2 className="text-lg font-semibold text-accent-purple">What this app is</h2>
          <p className="text-sm">
            Que DJ is a music-mixing tool. Songs and sound effects that people upload make up one
            shared music library, and the app plays them back as one continuous,
            automatically-mixed set.
          </p>
        </section>

        <section className="flex flex-col gap-2">
          <h2 className="text-lg font-semibold text-accent-purple">Account information</h2>
          <p className="text-sm">
            When you sign up, we store your name (if provided), email address, and a securely
            hashed password. We never store your password in plain text. This information is
            used only to authenticate you and is never sold or shared with third parties.
          </p>
        </section>

        <section className="flex flex-col gap-2">
          <h2 className="text-lg font-semibold text-accent-purple">Feedback you send</h2>
          <p className="text-sm">
            If you rate the app or send a comment from the feedback pop-up, we store the star
            rating, your comment, the page you were on, the app version, your browser&apos;s
            description of itself (its user agent), any screenshots you add, and your account, so we
            can read it and reply. It goes to the developer. We may use an AI service (Anthropic&apos;s
            Claude, run through GitHub) to work on a fix: it gets the comment, rating, page, app version,
            browser and screenshots, but not your account. Intern accounts also have their shift times
            and time in the app recorded. It is only used to improve Que DJ and is never sold. Deleting your account deletes the feedback saved with it.
          </p>
        </section>

        <section className="flex flex-col gap-2">
          <h2 className="text-lg font-semibold text-accent-purple">The shared music library</h2>
          <p className="text-sm">
            Every song and sound effect that is added to Que DJ becomes part of one music library
            that every signed-in account can see and play. Whoever added a file is not shown to
            other people, and the library is only listed to people who are signed in. Each file is
            stored at a long, hard-to-guess web address, so anyone who is given that exact address
            could open the file without signing in.
            Only the administrator can edit a song or sound or remove it from the library;
            everyone else can add files and play them.
          </p>
          <p className="text-sm">
            What other accounts cannot see: your playlists, the songs you mark Must-Play or
            Do-Not-Play, your hot cues, and your account details. The administrator of Que DJ can
            see, rename and delete every account&apos;s playlists, and can read the listening
            statistics described below. Taking a song out of one of your playlists never removes it
            from the library.
          </p>
          <p className="text-sm">
            Only upload music you have the right to share with the other people who use Que DJ.
          </p>
        </section>

        <section className="flex flex-col gap-2">
          <h2 className="text-lg font-semibold text-accent-purple">Listening statistics</h2>
          <p className="text-sm">
            While music is playing, Que DJ records how long each song was played: which account,
            which song, which playlist it was played from (if any), its genre, and the number of
            seconds, about every 30 seconds. The administrator uses this to see how the app is being
            used: hours played per account, per genre, per playlist and per song. It is not shared
            with anyone else, and it is deleted with your account.
          </p>
        </section>

        <section className="flex flex-col gap-2">
          <h2 className="text-lg font-semibold text-accent-purple">Device and activity data</h2>
          <p className="text-sm">
            Each browser that opens the app gets a random, anonymous device ID, kept in a cookie for
            two years. While the app is open and showing, it tells the server about every 30 seconds
            that the device is active, with the device&apos;s ID, its type of system (for example
            Windows or iOS), and the app version. The device ID is also kept with the songs played
            and uploaded from that device. The app keeps a log of changes to the library and to
            playlists: a song added or removed, a playlist created, renamed or deleted, and a
            playlist image added or removed, with whether an administrator or another account did it
            and from which device.
          </p>
          <p className="text-sm">
            The device ID has no name or email in it. The administrator uses all of this to see which
            devices are in use and how the app is used, and no one else can read it.
          </p>
        </section>

        <section className="flex flex-col gap-2">
          <h2 className="text-lg font-semibold text-accent-purple">Data sharing</h2>
          <p className="text-sm">
            We do not sell, rent, or share your personal information with any third party, and we do
            not use it for advertising. Music in the shared library is available only to people
            signed in to Que DJ.
          </p>
        </section>

        <section className="flex flex-col gap-2">
          <h2 className="text-lg font-semibold text-accent-purple">Data deletion</h2>
          <p className="text-sm">
            To request deletion of your account and its data (your details, playlists, marks and
            feedback), or the removal of a file you added to the shared library, contact us at the
            email below.
          </p>
        </section>

        <section className="flex flex-col gap-2">
          <h2 className="text-lg font-semibold text-accent-purple">Contact</h2>
          <p className="text-sm">
            Questions about this policy or your data? Reach us at{" "}
            <a href="mailto:cvasquez@fortecc.com" className="text-accent-purple hover:text-accent-pink font-medium">
              cvasquez@fortecc.com
            </a>
            .
          </p>
        </section>

        <Link href="/login" className="text-sm text-accent-purple hover:text-accent-pink font-medium">
          ← Back to login
        </Link>
      </div>
      </div>
    </div>
  );
}
