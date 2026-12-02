/** What the donation GIF shows. */
export interface DonationGifOptions {
  kind: 'donation' | 'subscription';
  /** 1–4: that many mugs; more: one mug and a "×N" counter. */
  coffees: number;
  /** Share of the monthly goal before and after the donation (1 = 100%); null: no goal bar. */
  goalFrom: number | null;
  goalTo: number | null;
}
