import { fieldAPI, type Field } from '../../../api/api';
import { reportBedLengths } from './geometryChangeBridge';

/** Saves a parcel and reports the beds that the server changed with its length (#3358). */
export async function saveParcel(id: number, data: Field): Promise<Field> {
  const response = await fieldAPI.update(id, data);
  const { bed_lengths: beds, ...parcel } = response.data;
  if (beds) reportBedLengths(beds, beds.batch_id);
  return parcel;
}
