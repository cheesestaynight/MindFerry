import { Model } from 'mongoose';
import libraryBriefSchema, { ILibraryBrief } from '~/schema/libraryBrief';
import { applyTenantIsolation } from '~/models/plugins/tenantIsolation';

export function createLibraryBriefModel(
  mongoose: typeof import('mongoose'),
): Model<ILibraryBrief> {
  applyTenantIsolation(libraryBriefSchema);
  return (
    mongoose.models.LibraryBrief ||
    mongoose.model<ILibraryBrief>('LibraryBrief', libraryBriefSchema)
  );
}
