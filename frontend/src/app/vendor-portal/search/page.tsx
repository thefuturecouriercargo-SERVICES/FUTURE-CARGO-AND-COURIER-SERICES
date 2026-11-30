"use client";

import { useEffect } from "react";
import { useRouter } from "next/navigation";

/** The old Search page is replaced by Daily (new entry CNs by date); searching is on Home. */
export default function VendorSearchPage() {
  const router = useRouter();
  useEffect(() => {
    router.replace("/vendor-portal/daily");
  }, [router]);
  return null;
}
