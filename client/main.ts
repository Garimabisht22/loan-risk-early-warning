import { provideHttpClient } from '@angular/common/http';
import { bootstrapApplication } from '@angular/platform-browser';
import { AppComponent } from './app.component';

// Start the standalone workspace and register Angular's HTTP client for the API service.
bootstrapApplication(AppComponent, { providers: [provideHttpClient()] }).catch(console.error);
