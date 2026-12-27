export type CustomerActivityErrand = {
  id: string;
  public_code: string;
  title: string;
  category: string;
  description?: string;
  status: string;
  customer_name?: string;
  provider_name?: string | null;
  provider_id?: string | null;
  service_fee_amount?: string | number | null;
  pickup_location?: string | null;
  destination_location?: string | null;
  service_payment_method?: string | null;
  payment_status?: string | null;
  created_at?: string | null;
  activity_at?: string | null;
  customer_charge_amount?: string | number | null;
  customer_payment_count?: string | number | null;
  transport_type?: string | null;
  runner_name?: string | null;
};

let cachedCustomerActivity: CustomerActivityErrand[] | null = null;

let customerActivityRequest: Promise<CustomerActivityErrand[]> | null = null;

let cacheGeneration = 0;

const listeners = new Set<() => void>();

function notify() {
  listeners.forEach((listener) => listener());
}

export function getCachedCustomerActivity() {
  return cachedCustomerActivity;
}

export function subscribeToCustomerActivityCache(
  listener: () => void,
) {
  listeners.add(listener);

  return () => {
    listeners.delete(listener);
  };
}

export function clearCustomerActivityCache() {
  cacheGeneration += 1;
  cachedCustomerActivity = null;
  customerActivityRequest = null;
  notify();
}

export function loadCustomerActivity(
  fetcher: () => Promise<{ errands: CustomerActivityErrand[] }>,
): Promise<CustomerActivityErrand[]> {
  if (!customerActivityRequest) {
    const requestGeneration = cacheGeneration;

    let request: Promise<CustomerActivityErrand[]>;

    request = fetcher()
      .then((result) => {
        const items = Array.isArray(result.errands)
          ? result.errands
          : [];

        if (requestGeneration !== cacheGeneration) {
          return loadCustomerActivity(fetcher);
        }

        cachedCustomerActivity = items;
        notify();

        return items;
      })
      .finally(() => {
        if (customerActivityRequest === request) {
          customerActivityRequest = null;
        }
      });

    customerActivityRequest = request;
  }

  return customerActivityRequest;
}