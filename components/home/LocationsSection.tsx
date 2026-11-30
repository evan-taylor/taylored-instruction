import { CityLinkList } from "@/components/locations/ClassesNearYou";

export const LocationsSection = () => (
  <section className="bg-background py-16">
    <div className="container mx-auto px-4">
      <div className="max-w-2xl">
        <h2 className="mb-2 text-primary text-sm uppercase tracking-wider">
          Classes near you
        </h2>
        <h3 className="mb-4 font-bold text-3xl text-text md:text-4xl">
          Where we teach
        </h3>
        <p className="mb-6 text-text-light">
          Public classes meet in Vancouver and Camas, Washington, with seasonal
          dates in San Luis Obispo. Portland students cross the river for class
          or book a group session at their workplace.
        </p>
      </div>
      <CityLinkList />
    </div>
  </section>
);
